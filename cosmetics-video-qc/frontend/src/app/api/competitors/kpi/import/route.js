import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import { KPI_PLATFORMS, buildRows, diffAgainstStored, parseCsv, parseHeader } from "@/lib/csvImport";
import { internalError } from "@/lib/apiError";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/** Hard upload limit; the file is parsed in this route, never stored. */
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_ROWS = 20000;
// PostgREST rejects long URLs; 20k periods in one `.in()` is hundreds of KB.
const PERIOD_LOOKUP_CHUNK = 50;
// Supabase/PostgREST caps one response at 1000 rows by default.
const LOOKUP_PAGE_SIZE = 1000;

async function readStoredMetrics(supabase, { platform, account, periods }) {
  const stored = [];
  for (let index = 0; index < periods.length; index += PERIOD_LOOKUP_CHUNK) {
    const chunk = periods.slice(index, index + PERIOD_LOOKUP_CHUNK);
    let from = 0;
    while (true) {
      const { data, error } = await supabase
        .from("kpi_manual_metrics")
        .select("metric,platform,account,period_start,value")
        .eq("platform", platform)
        .eq("account", account)
        .in("period_start", chunk)
        .range(from, from + LOOKUP_PAGE_SIZE - 1);
      if (error) {
        const lookupError = new Error(`Could not read existing KPI rows: ${error.message}`);
        lookupError.status = 500;
        throw lookupError;
      }
      const rows = data || [];
      stored.push(...rows);
      if (rows.length < LOOKUP_PAGE_SIZE) break;
      from += LOOKUP_PAGE_SIZE;
      if (from >= MAX_ROWS * 11) {
        const limitError = new Error("Existing KPI rows exceed the safe lookup limit");
        limitError.status = 500;
        throw limitError;
      }
    }
  }
  return stored;
}

/**
 * P14 — the CSV import, in two steps and never silently.
 *
 *   POST ?mode=preview  -> parse, validate and diff against what is stored (writes nothing)
 *   POST ?mode=commit   -> write the rows, after the user confirmed the diff
 *
 * The real export formats are unknown, so the client sends the chosen mapping with the
 * file; this route never guesses a column meaning. P23: access is the Supabase session
 * enforced by middleware; the extra admin key was removed.
 */
async function readUpload(request) {
  // RUN 11 / F-24: formData() buffers the whole body before file.size can be checked.
  // Refuse an obviously oversized request from Content-Length first (with headroom for
  // the multipart boundaries and the mapping JSON), so a large body is never read.
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BYTES + 256 * 1024) {
    const error = new Error("The file is larger than 10 MB");
    error.status = 413;
    throw error;
  }
  const form = await request.formData().catch(() => null);
  if (!form) throw new Error("Send the file as multipart/form-data");
  const file = form.get("file");
  if (!file || typeof file === "string") throw new Error("No CSV file was attached");
  if (file.size > MAX_BYTES) throw new Error("The file is larger than 10 MB");
  const text = await file.text();
  const rows = parseCsv(text);
  if (rows.length === 0) throw new Error("The file is empty");
  if (rows.length > MAX_ROWS + 1) throw new Error(`The file has more than ${MAX_ROWS} rows`);

  const json = (name, fallback) => {
    const raw = form.get(name);
    if (!raw || typeof raw !== "string") return fallback;
    try {
      return JSON.parse(raw);
    } catch (_) {
      return fallback;
    }
  };
  return {
    fileName: file.name || "upload.csv",
    rows,
    header: parseHeader(rows),
    dateColumn: Number(json("dateColumn", form.get("dateColumn"))),
    mappings: json("mappings", []),
    platform: String(form.get("platform") || "").toLowerCase(),
    account: String(form.get("account") || "").trim(),
  };
}

function shapeUpload(upload) {
  const dataRows = upload.rows.slice(1);
  if (!KPI_PLATFORMS.includes(upload.platform)) {
    return { ...upload, dataRows, built: { rows: [], errors: ["Choose a supported platform"] } };
  }
  return {
    ...upload,
    dataRows,
    built: buildRows({
      rows: dataRows,
      header: upload.header,
      dateColumn: upload.dateColumn,
      mappings: upload.mappings,
      platform: upload.platform,
      account: upload.account,
    }),
  };
}

export async function POST(request) {
  const supabase = getServerSupabase();

  const mode = new URL(request.url).searchParams.get("mode") || "preview";
  try {
    const upload = shapeUpload(await readUpload(request));
    const parsed = upload.built;

    // What is already stored for these exact keys, so a re-import shows a diff.
    const periods = [...new Set(parsed.rows.map((row) => row.periodStart))];
    const stored = periods.length
      ? await readStoredMetrics(supabase, {
        platform: upload.platform,
        account: upload.account,
        periods,
      })
      : [];
    const diff = diffAgainstStored(parsed.rows, stored);

    const preview = {
      fileName: upload.fileName,
      header: upload.header,
      totalRows: upload.rows.length - 1,
      parsed: parsed.rows.length,
      errors: parsed.errors,
      preview: parsed.rows.slice(0, 20),
      diff,
      platform: upload.platform,
      account: upload.account,
    };

    if (mode !== "commit") return NextResponse.json(preview);

    if (parsed.errors.length) {
      return NextResponse.json({ ...preview, error: "Fix the validation errors before importing" }, { status: 400 });
    }
    if (diff.needsConfirmation) {
      const confirmed = String(request.headers.get("x-kpi-confirm") || "") === "1";
      if (!confirmed) {
        return NextResponse.json({ ...preview, error: "These periods already exist; confirm the diff to replace them" }, { status: 409 });
      }
    }
    if (!parsed.rows.length) {
      return NextResponse.json({ ...preview, error: "Nothing to import: every value cell was empty" }, { status: 400 });
    }

    const { data: importRow, error: importError } = await supabase
      .from("kpi_imports")
      .insert({
        platform: upload.platform,
        account: upload.account,
        file_name: upload.fileName,
        row_count: parsed.rows.length,
        imported_by: request.headers.get("x-kpi-actor") || "admin",
      })
      .select("id")
      .single();
    if (importError) throw new Error(`Could not record the import: ${importError.message}`);

    const payload = parsed.rows.map((row) => ({
      import_id: importRow?.id || null,
      platform: row.platform,
      account: row.account,
      metric: row.metric,
      period_start: row.periodStart,
      period_end: row.periodEnd,
      value: row.value,
    }));
    // Only after the explicit confirmation above: replace the confirmed keys, insert the rest.
    const { error: upsertError } = await supabase
      .from("kpi_manual_metrics")
      .upsert(payload, { onConflict: "platform,account,metric,period_start" });
    if (upsertError) throw new Error(`Could not store the metrics: ${upsertError.message}`);

    return NextResponse.json({
      imported: payload.length,
      importId: importRow?.id || null,
      replaced: diff.changed,
      unchanged: diff.unchanged,
    });
  } catch (error) {
    // RUN 11 / F-24: a rejected UPLOAD (too large, wrong shape, unreadable CSV) is the
    // caller's error and already carries the sentence to show. Only 4xx statuses are
    // surfaced; a 5xx (a failed read, an unexpected error) still goes through
    // internalError so no internal text can reach the body.
    const status = Number(error?.status);
    if (Number.isInteger(status) && status >= 400 && status < 500) {
      return NextResponse.json({ error: error.message }, { status });
    }
    return internalError(error, { route: "competitors/kpi/import" });
  }
}

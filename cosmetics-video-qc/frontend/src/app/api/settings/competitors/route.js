import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import fs from "fs";
import path from "path";
import { getServerSupabase } from "@/lib/supabaseServer";
import { applyClearedFields, createSupabaseCompetitorStore, buildCompetitorRecords, firstInvalidCompetitorLink, restoreRemovedRows } from "@/lib/competitorStore";
import { MAX_OWN_BRANDS, ownBrandsValidationError, splitCompetitorsByScope } from "@/lib/ownBrands";
import { buildBrandViews } from "@/lib/competitorSettings";
import { preventResurrection } from "@/lib/competitorActive";
import { selectInChunks } from "@/lib/supabaseChunk";

export const dynamic = "force-dynamic";
export const revalidate = 0;

function getEnvPath() {
  const candidates = [
    path.resolve(process.cwd(), "../backend/.env"),
    path.resolve(process.cwd(), "backend/.env"),
    path.resolve(process.cwd(), ".env"),
  ];
  return candidates.find((p) => {
    try {
      return fs.existsSync(p);
    } catch (_) {
      return false;
    }
  }) || candidates[0];
}

function updateEnvFile(filePath, updates) {
  try {
    let content = "";
    if (fs.existsSync(filePath)) {
      content = fs.readFileSync(filePath, "utf-8");
    }

    const lines = content.split(/\r?\n/);
    const matchedKeys = new Set();

    const newLines = lines.map((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) return line;
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx !== -1) {
        const key = trimmed.slice(0, eqIdx).trim();
        if (key in updates) {
          matchedKeys.add(key);
          return `${key}=${updates[key]}`;
        }
      }
      return line;
    });

    for (const [k, v] of Object.entries(updates)) {
      if (!matchedKeys.has(k)) {
        newLines.push(`${k}=${v}`);
      }
    }

    fs.writeFileSync(filePath, newLines.join("\n"), "utf-8");
  } catch (_) {}
}

export async function GET(request) {
  try {
    const scope = new URL(request.url || "http://localhost").searchParams.get("scope") === "own"
      ? "own"
      : "tracked";
    const supabase = getServerSupabase();
    const [{ data: rows, error }, { data: fbSetting }] = await Promise.all([
      supabase.from("competitors").select("*")
        .order("name", { ascending: true })
        .order("created_at", { ascending: true })
        .order("id", { ascending: true }),
      supabase.from("settings").select("value").eq("key", "facebook_urls").maybeSingle(),
    ]);

    if (error) {
      throw new Error(`Failed to query competitors: ${error.message}`);
    }

    const fbFallback = (fbSetting && fbSetting.value && typeof fbSetting.value === "object")
      ? fbSetting.value
      : {};

    // P20: the two Settings blocks never see each other's rows.
    const scoped = splitCompetitorsByScope(rows || []);
    const scopedRows = scope === "own" ? scoped.own : scoped.tracked;

    // P24: one stable brand per name; one chosen row per platform (active first).
    const brands = buildBrandViews(scopedRows, { isOwn: scope === "own" });
    return NextResponse.json(brands);
  } catch (err) {
    return internalError(err, { route: "settings/competitors" });
  }
}

export async function POST(request) {
  try {
    const body = await request.json();
    // P20: `{scope:"own", competitors:[...]}` is the Our brands block; a bare array keeps
    // the tracked-block contract.
    const scope = !Array.isArray(body) && body?.scope === "own" ? "own" : "tracked";
    const competitors = Array.isArray(body)
      ? body
      : (Array.isArray(body?.competitors) ? body.competitors : null);
    if (!competitors) {
      return NextResponse.json({ error: "Expected an array of competitor objects" }, { status: 400 });
    }

    const supabase = getServerSupabase();
    if (scope === "own") {
      // P23: the Supabase session (middleware) is the only gate. Validation still runs.
      const ownError = ownBrandsValidationError(competitors);
      if (ownError) return NextResponse.json({ error: ownError }, { status: 400 });
    }

    // P4.4: upsert-only. Removing a row is the explicit DELETE route; posting a
    // stale page must never delete rows that were added elsewhere.
    // P4.1 STEP 2: a link for the wrong platform is a 400, not a 500.
    const invalid = firstInvalidCompetitorLink(competitors);
    if (invalid) {
      return NextResponse.json(
        { error: `${invalid.name}: ${invalid.message}`, field: invalid.field, platform: invalid.platform },
        { status: 400 },
      );
    }

    // P20: never flip or overwrite a row that belongs to the other block.
    const built = buildCompetitorRecords(competitors, { isOwn: scope === "own" });
    for (const record of built.records) {
      const { data: existing } = await supabase
        .from("competitors")
        .select("id,name,is_own")
        .eq("platform", record.platform)
        .eq("handle", record.handle)
        .limit(1);
      const row = Array.isArray(existing) ? existing[0] : null;
      if (!row) continue;
      const belongsToOwn = row.is_own === true;
      if (scope === "own" && !belongsToOwn) {
        return NextResponse.json({
          error: `${record.name}: this link is already a tracked competitor; remove it there first`,
        }, { status: 409 });
      }
      if (scope === "tracked" && belongsToOwn) {
        return NextResponse.json({
          error: `${record.name}: this link belongs to Our brands; edit it in the Our brands block`,
        }, { status: 409 });
      }
    }

    await restoreRemovedRows(supabase, built.records, { isOwn: scope === "own" });

    // P33: never resurrect a superseded inactive duplicate through a stale save.
    const names = [...new Set(built.records.map((record) => record.name))];
    let existingRows = [];
    if (names.length) {
      const { data } = await selectInChunks(supabase, {
        table: "competitors",
        columns: "name,platform,handle,is_active",
        column: "name",
        values: names,
      });
      existingRows = data || [];
    }
    const guarded = preventResurrection(built.records, existingRows);
    const inactiveKeys = new Set(
      guarded
        .filter((record) => record.is_active === false)
        .map((record) => `${record.platform}|${record.handle}`),
    );

    // P24: a named brand with no links writes nothing. Say so honestly instead of "Saved".
    const rowsWritten = built.records.length;
    if (rowsWritten === 0) {
      return NextResponse.json({
        success: true, scope, rowsWritten: 0, saved: 0, synced_env: false,
      });
    }

    // P24/P21: when a link changes for the same brand+platform, the previous row is
    // deactivated (never deleted), so two active rows cannot accumulate.
    for (const record of built.records) {
      const { error: supersedeError } = await supabase
        .from("competitors")
        .update({ is_active: false })
        .eq("name", record.name)
        .eq("platform", record.platform)
        .eq("is_own", scope === "own")
        .eq("is_active", true)
        .neq("handle", record.handle);
      if (supersedeError) throw new Error(supersedeError.message);
    }

    const store = createSupabaseCompetitorStore(supabase);
    const result = await store.save(competitors, { isOwn: scope === "own", inactiveKeys });

    await applyClearedFields(supabase, competitors, { isOwn: scope === "own" });

    let syncedEnv = false;
    if (scope !== "own" && !process.env.VERCEL) {
      try {
        updateEnvFile(getEnvPath(), {
          COMPETITOR_ACCOUNTS_INSTAGRAM: result.activeIg.join(","),
          COMPETITOR_ACCOUNTS_TIKTOK: result.activeTt.join(","),
          COMPETITOR_ACCOUNTS_FACEBOOK: result.activeFb.join(","),
        });
        syncedEnv = true;
      } catch (_) {}
    }

    return NextResponse.json({
      success: true,
      scope,
      rowsWritten,
      saved: result.saved,
      synced_env: syncedEnv,
      max_own_brands: MAX_OWN_BRANDS,
    });
  } catch (err) {
    return internalError(err, { route: "settings/competitors" });
  }
}


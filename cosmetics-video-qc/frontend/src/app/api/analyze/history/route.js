import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { enrichHistoryFallbackRows } from "@/lib/historyList";
import { withLatestVersions } from "@/lib/videoVersions";
import { decodeHistoryCursor, encodeHistoryCursor, cursorFilter, HISTORY_PAGE_SIZE } from "@/lib/historyCursor";

export const dynamic = "force-dynamic";

// analysis_jobs stores completed_at, not finished_at. The old finished_at column
// made PostgREST reject the whole embedded select, so every row silently used the
// fallback select and showed FILE "unknown" and the report platform.
// RUN 5n / Step 2: the History row derives its verdict from the SAME evidence as
// the detail page. PostgREST can project one JSON sub-path out of full_report_json,
// so the per-check states come along without a second query and without a schema
// change (verified read-only against production). reports.status is not enough:
// it stays "completed" when only a CHECK could not run.
const HISTORY_COLUMNS =
  "id, job_id, video_id, platform, verdict, status, must_fix_count, pdf_key, created_at, " +
  "checks:full_report_json->artifacts->checks, " +
  "videos(filename), analysis_jobs(created_by_email, target_platforms, status, created_at, started_at, completed_at)";

const HISTORY_FALLBACK_COLUMNS =
  "id, job_id, video_id, platform, verdict, status, must_fix_count, pdf_key, created_at, " +
  "checks:full_report_json->artifacts->checks";

async function loadFallbackRelations(supabase, rows) {
  const videoIds = [...new Set(rows.map((row) => row.video_id).filter(Boolean))];
  const jobIds = [...new Set(rows.map((row) => row.job_id).filter(Boolean))];
  const [videos, jobs] = await Promise.all([
    videoIds.length
      ? supabase.from("videos").select("id, filename").in("id", videoIds)
      : Promise.resolve({ data: [] }),
    jobIds.length
      ? supabase
          .from("analysis_jobs")
          .select("id, created_by_email, target_platforms, status, created_at, started_at, completed_at")
          .in("id", jobIds)
      : Promise.resolve({ data: [] }),
  ]);
  return {
    videos: videos.error ? [] : videos.data || [],
    jobs: jobs.error ? [] : jobs.data || [],
  };
}

/**
 * One page of history, keyset-paginated on (created_at, id) descending.
 *
 * `created_at` is not unique, so an offset would duplicate or skip rows when two
 * reports share a timestamp. The cursor is the last row's tuple; the filter is
 * `(created_at < cursor_at) OR (created_at = cursor_at AND id < cursor_id)`,
 * ordered by the same tuple, which is stable across concurrent inserts.
 */
function applyCursor(query, cursor) {
  const filter = cursorFilter(cursor);
  if (!filter) return query;
  return query.or(filter);
}

export async function GET(request) {
  try {
    const supabase = getServerSupabase();
    const url = new URL(request.url);
    const cursor = decodeHistoryCursor(url.searchParams.get("cursor"));
    const limit = Math.min(
      Math.max(Number(url.searchParams.get("limit")) || HISTORY_PAGE_SIZE, 1),
      100,
    );

    let query = supabase
      .from("reports")
      .select(HISTORY_COLUMNS)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(limit);
    query = applyCursor(query, cursor);

    const { data, error } = await query;

    if (!error) {
      const rows = data || [];
      return NextResponse.json({
        // One row per video. The cursor still comes from the raw page, so hiding an
        // older version can shorten a page but never skips a report.
        jobs: await withLatestVersions(supabase, rows),
        degraded: false,
        nextCursor: encodeHistoryCursor(rows, limit),
      });
    }

    // Older rows can miss the embedded relations; the list still has to render.
    // The failure is logged and reported as degraded, never hidden.
    console.warn(`history relation query degraded: ${error.message}`);
    let fallbackQuery = supabase
      .from("reports")
      .select(HISTORY_FALLBACK_COLUMNS)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(limit);
    fallbackQuery = applyCursor(fallbackQuery, cursor);
    const fallback = await fallbackQuery;

    if (fallback.error) {
      return internalError(fallback.error, { route: "analyze/history" });
    }

    const rows = fallback.data || [];
    let relations = { videos: [], jobs: [] };
    try {
      relations = await loadFallbackRelations(supabase, rows);
    } catch (relationError) {
      // The list still renders without file names; never turn a degraded list
      // into a 500 because the by-id enrichment failed.
      console.warn(`history fallback relation lookup failed: ${relationError.message}`);
    }
    return NextResponse.json({
      jobs: enrichHistoryFallbackRows(rows, relations.videos, relations.jobs),
      degraded: true,
      nextCursor: encodeHistoryCursor(rows, limit),
    });
  } catch (err) {
    return internalError(err, { route: "analyze/history" });
  }
}

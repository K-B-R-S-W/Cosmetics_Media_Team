import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import { enrichHistoryFallbackRows } from "@/lib/historyList";

export const dynamic = "force-dynamic";

// analysis_jobs stores completed_at, not finished_at. The old finished_at column
// made PostgREST reject the whole embedded select, so every row silently used the
// fallback select and showed FILE "unknown" and the report platform.
const HISTORY_COLUMNS =
  "id, job_id, video_id, platform, verdict, status, must_fix_count, pdf_key, created_at, " +
  "videos(filename), analysis_jobs(created_by_email, target_platforms, status, created_at, started_at, completed_at)";

const HISTORY_FALLBACK_COLUMNS =
  "id, job_id, video_id, platform, verdict, status, must_fix_count, pdf_key, created_at";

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

// P4.3: one list route for the Analyzer History list. The report detail stays on the
// existing /api/analyze/[jobId]/report route — this only lists the saved reports.
export async function GET() {
  try {
    const supabase = getServerSupabase();

    const { data, error } = await supabase
      .from("reports")
      .select(HISTORY_COLUMNS)
      .order("created_at", { ascending: false })
      .limit(50);

    if (!error) {
      return NextResponse.json({ jobs: data || [], degraded: false });
    }

    // Older rows can miss the embedded relations; the list still has to render.
    // The failure is logged and reported as degraded, never hidden.
    console.warn(`history relation query degraded: ${error.message}`);
    const fallback = await supabase
      .from("reports")
      .select(HISTORY_FALLBACK_COLUMNS)
      .order("created_at", { ascending: false })
      .limit(50);

    if (fallback.error) {
      return NextResponse.json(
        { error: `Failed to load history: ${fallback.error.message}` },
        { status: 500 }
      );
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
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

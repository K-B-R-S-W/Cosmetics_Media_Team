import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import { mapHistoryRows } from "@/lib/historyList";

export const dynamic = "force-dynamic";

const HISTORY_COLUMNS =
  "id, job_id, video_id, platform, verdict, status, must_fix_count, pdf_key, created_at, " +
  "videos(filename), analysis_jobs(created_by_email, target_platforms, status)";

const HISTORY_FALLBACK_COLUMNS =
  "id, job_id, video_id, platform, verdict, status, must_fix_count, pdf_key, created_at";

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
      return NextResponse.json({ jobs: mapHistoryRows(data || []) });
    }

    // Older rows can miss the embedded relations; the list still has to render.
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

    return NextResponse.json({ jobs: mapHistoryRows(fallback.data || []) });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import { dailyBudgetUsd, summarizeCosts } from "@/lib/costSummary";
import { selectInChunks } from "@/lib/supabaseChunk";

export const dynamic = "force-dynamic";

// P4.3: the Costs tab reads the existing usage_events ledger (P2.1 writes it) — no
// second ledger and no new chart library. Today's and this month's totals plus the
// per-video cost, with the DAILY_BUDGET_USD budget and its "reached" state.
export async function GET() {
  try {
    const supabase = getServerSupabase();
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();

    const { data: usageRows, error } = await supabase
      .from("usage_events")
      .select("job_id, estimated_cost_usd, timestamp, model")
      .gte("timestamp", monthStart)
      .order("timestamp", { ascending: false })
      .limit(5000);

    if (error) {
      return NextResponse.json({ error: `Failed to load usage: ${error.message}` }, { status: 500 });
    }

    const jobIds = [...new Set((usageRows || []).map((row) => row.job_id).filter(Boolean))];
    let jobRows = [];
    if (jobIds.length > 0) {
      // Up to 5,000 usage rows: chunk the id list so the URL stays small.
      const { data } = await selectInChunks(supabase, {
        table: "analysis_jobs",
        columns: "id, video_id",
        values: jobIds,
      });
      jobRows = data || [];
    }

    const videoIds = [...new Set(jobRows.map((job) => job.video_id).filter(Boolean))];
    let videoRows = [];
    if (videoIds.length > 0) {
      const { data } = await selectInChunks(supabase, {
        table: "videos",
        columns: "id, filename",
        values: videoIds,
      });
      videoRows = data || [];
    }

    return NextResponse.json(
      summarizeCosts({
        usageRows: usageRows || [],
        jobRows,
        videoRows,
        dailyBudgetUsd: dailyBudgetUsd(process.env),
        now,
      })
    );
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

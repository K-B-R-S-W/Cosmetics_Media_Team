import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { launchBackend } from "@/lib/backendLauncher";
import { POST_REFRESH_KIND } from "@/lib/competitorCheck";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/** The caps the backend enforces, so the page can show them before the click. */
const MAX_ITEMS = Number.parseInt(process.env.POST_REFRESH_MAX_ITEMS || "30", 10) || 30;
const MAX_USD = Number.parseFloat(process.env.POST_REFRESH_MAX_USD || "0.25") || 0.25;

/**
 * P13 - queue a watchlist post refresh, the same way Check progress does.
 *
 * The route only writes one queued `competitor_check_runs` row (kind='post_refresh') and
 * launches the detached backend module; the scrape itself happens there, never inside the
 * web request. On Vercel there is no local backend, so the caller gets the existing
 * "needs the backend" reason instead of a half-started run.
 */
export async function GET() {
  return NextResponse.json({ maxItems: MAX_ITEMS, maxUsd: MAX_USD, kind: POST_REFRESH_KIND });
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const supabase = getServerSupabase();
    const runId = crypto.randomUUID();

    const { error } = await supabase.from("competitor_check_runs").insert({
      id: runId,
      status: "queued",
      kind: POST_REFRESH_KIND,
      requested_by: body.requestedBy || "competitors-page",
      competitor_ids: [],
      per_competitor_results: [],
    });
    if (error) throw new Error(`Failed to queue the refresh: ${error.message}`);

    const launch = launchBackend("competitors.refresh_posts", ["--run-id", runId]);
    if (!launch.launched) {
      // Leave no orphan queued row when nothing can pick it up.
      await supabase.from("competitor_check_runs").update({
        status: "refused",
        error_message: launch.reason,
        finished_at: new Date().toISOString(),
      }).eq("id", runId);
      return NextResponse.json({ error: launch.reason, runId: null }, { status: 503 });
    }

    return NextResponse.json({
      runId,
      status: "queued",
      kind: POST_REFRESH_KIND,
      maxItems: MAX_ITEMS,
      maxUsd: MAX_USD,
    });
  } catch (error) {
    return internalError(error, { route: "competitors/posts/refresh", extra: { runId: null } });
  }
}

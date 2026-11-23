import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { ACTIVE_JOB_LIMIT, ACTIVE_JOB_STATUSES, mapActiveJobs } from "@/lib/activeJobs";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const fetchCache = "force-no-store";

// Exactly the status route's headers: this list is live data for every poll.
const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
  "CDN-Cache-Control": "no-store",
  "Vercel-CDN-Cache-Control": "no-store",
  Pragma: "no-cache",
  Expires: "0",
};

const ACTIVE_JOB_COLUMNS =
  "id, status, current_stage, progress_pct, created_at, started_at, heartbeat_at, " +
  "target_platforms, created_by, created_by_email, videos(filename)";

// RUN 8: read-only. No insert/update/RPC, no worker wake, and no email logging.
export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }

    const supabase = getServerSupabase();
    const { data, error } = await supabase
      .from("analysis_jobs")
      .select(ACTIVE_JOB_COLUMNS)
      .in("status", ACTIVE_JOB_STATUSES)
      .order("created_at", { ascending: true })
      .limit(ACTIVE_JOB_LIMIT);

    if (error) {
      return internalError(error, { route: "analyze/active" });
    }

    return NextResponse.json(
      {
        jobs: mapActiveJobs(data || [], {
          userId: user.id,
          userEmail: user.email,
        }),
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch (error) {
    return internalError(error, { route: "analyze/active" });
  }
}

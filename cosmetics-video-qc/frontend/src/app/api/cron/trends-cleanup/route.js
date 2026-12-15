import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { isCronAuthorized } from "@/lib/competitorSchedule";
import { checkCompany } from "@/lib/companyGuard";
import { sweepExpiredVideos } from "@/lib/trends/cleanup.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * The second daily Vercel cron: Trends video expiry.
 *
 * Auth is the same `Authorization: Bearer $CRON_SECRET` the competitor cron uses.
 * It deletes only trends/videos/ objects through s3Server and never deletes a row.
 * It also runs the opportunistic sweep the Shortlist tab calls, so the same rules
 * apply from both entry points.
 */
export async function GET(request) {
  const secret = process.env.CRON_SECRET;
  if (!isCronAuthorized(request.headers.get("authorization"), secret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const supabase = getServerSupabase();
    const company = await checkCompany(supabase);
    if (!company.ok) {
      return NextResponse.json({ error: "Company mismatch" }, { status: 503 });
    }
    const result = await sweepExpiredVideos(supabase, { now: new Date() });
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    return internalError(error, { route: "cron/trends-cleanup" });
  }
}

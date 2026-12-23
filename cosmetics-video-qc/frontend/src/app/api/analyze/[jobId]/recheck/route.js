import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { isUuid } from "@/lib/ids";
import { loadRecheckInfo } from "@/lib/videoVersions";

export const dynamic = "force-dynamic";

// Read-only: what the "Upload fixed version" popup needs before anything is uploaded.
export async function GET(request, { params }) {
  try {
    const { jobId } = await params;
    if (!isUuid(jobId)) return NextResponse.json({ error: "Invalid jobId" }, { status: 400 });
    const info = await loadRecheckInfo(getServerSupabase(), jobId);
    if (!info) return NextResponse.json({ error: "Report not found" }, { status: 404 });
    return NextResponse.json(info, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return internalError(err, { route: "analyze/[jobId]/recheck" });
  }
}

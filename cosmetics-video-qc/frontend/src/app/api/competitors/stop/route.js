import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import {
  ACTIVE_SCAN_STATUSES,
  buildCancelDetails,
  isActiveScanStatus,
  parseScanDetails,
  validateStopRequest,
} from "@/lib/stopScan";

export async function POST(request) {
  try {
    let body = {};
    try {
      body = await request.json();
    } catch {
      body = {};
    }
    const checked = validateStopRequest(body);
    if (checked.error) {
      return NextResponse.json({ error: checked.error }, { status: 400 });
    }

    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const supabase = getServerSupabase();
    const { data: rows, error: readError } = await supabase
      .from("scraper_runs")
      .select("id,status,details")
      .eq("id", checked.runId)
      .limit(1);

    if (readError) {
      return NextResponse.json({ error: `Could not read the scan: ${readError.message}` }, { status: 500 });
    }
    const row = rows?.[0];
    if (!row) {
      return NextResponse.json({ error: "Unknown scan run" }, { status: 404 });
    }
    if (!isActiveScanStatus(row.status)) {
      return NextResponse.json({ error: "The scan is no longer active" }, { status: 409 });
    }

    const details = buildCancelDetails(parseScanDetails(row.details), user);
    const { data: updated, error: updateError } = await supabase
      .from("scraper_runs")
      .update({ details })
      .eq("id", checked.runId)
      .in("status", ACTIVE_SCAN_STATUSES)
      .select("id,status");

    if (updateError) {
      return NextResponse.json({ error: `Could not stop the scan: ${updateError.message}` }, { status: 500 });
    }
    if (!updated?.length) {
      return NextResponse.json({ error: "The scan is no longer active" }, { status: 409 });
    }
    return NextResponse.json({ success: true, runId: checked.runId, cancelRequested: true });
  } catch (err) {
    console.error("[competitors/stop] unexpected failure:", err);
    return NextResponse.json({ error: "Could not stop the scan" }, { status: 500 });
  }
}

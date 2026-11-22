import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";

export const dynamic = "force-dynamic";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function POST(_request, { params }) {
  const jobId = (await params)?.jobId;
  if (!jobId || !UUID_PATTERN.test(jobId)) {
    return NextResponse.json({ error: "Invalid analysis job ID" }, { status: 400 });
  }

  try {
    const supabase = getServerSupabase();
    const { data, error } = await supabase.rpc("cancel_analysis_job", {
      p_job_id: jobId,
    });

    if (error) {
      console.error("Analysis cancellation RPC failed", { code: error.code });
      return NextResponse.json({ error: "Unable to cancel analysis" }, { status: 500 });
    }

    if (data?.length) {
      return NextResponse.json({ success: true, status: "cancelled" });
    }

    const { data: existing, error: lookupError } = await supabase
      .from("analysis_jobs")
      .select("status")
      .eq("id", jobId)
      .maybeSingle();

    if (lookupError) {
      return NextResponse.json({ error: "Unable to verify analysis status" }, { status: 500 });
    }
    if (!existing) {
      return NextResponse.json({ error: "Analysis job not found" }, { status: 404 });
    }
    if (existing.status === "cancelled") {
      return NextResponse.json({ success: true, status: "cancelled", alreadyCancelled: true });
    }

    return NextResponse.json(
      { error: `Analysis is already ${existing.status}`, status: existing.status },
      { status: 409 },
    );
  } catch (error) {
    console.error("Analysis cancellation failed", { errorType: error?.constructor?.name || "Error" });
    return NextResponse.json({ error: "Unable to cancel analysis" }, { status: 500 });
  }
}

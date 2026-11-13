import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { isUuid } from "@/lib/ids";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(_request, { params }) {
  try {
    const { reportId } = await params;
    if (!isUuid(reportId)) {
      return NextResponse.json({ error: "Invalid report id" }, { status: 400 });
    }
    const supabase = getServerSupabase();
    const { data, error } = await supabase
      .from("competitor_reports")
      .select("id,created_at,status,model,facts_json,verdict_json,facts_hash,check_run_id,pdf_key")
      .eq("id", reportId)
      .maybeSingle();
    if (error) throw new Error(`Failed to load the report: ${error.message}`);
    if (!data) return NextResponse.json({ error: "Report not found" }, { status: 404 });

    return NextResponse.json({
      id: data.id,
      createdAt: data.created_at,
      status: data.status,
      model: data.model,
      factsHash: data.facts_hash,
      checkRunId: data.check_run_id,
      hasPdf: Boolean(data.pdf_key),
      facts: data.facts_json,
      verdict: data.verdict_json,
    });
  } catch (error) {
    return internalError(error, { route: "competitors/reports/reportId" });
  }
}

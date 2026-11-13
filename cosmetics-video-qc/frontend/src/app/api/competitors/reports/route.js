import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  try {
    const supabase = getServerSupabase();
    const { data, error } = await supabase
      .from("competitor_reports")
      .select("id,created_at,status,model,facts_hash,check_run_id")
      .order("created_at", { ascending: false })
      .limit(30);
    if (error) throw new Error(`Failed to load reports: ${error.message}`);

    const reports = (data || []).map((row) => ({
      id: row.id,
      createdAt: row.created_at,
      status: row.status,
      model: row.model,
      checkRunId: row.check_run_id,
    }));
    return NextResponse.json({ reports });
  } catch (error) {
    return internalError(error, { route: "competitors/reports", extra: { reports: [] } });
  }
}

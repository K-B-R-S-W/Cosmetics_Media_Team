import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import { isUuid } from "@/lib/ids";
import { buildCompetitorPdfExportTarget } from "@/lib/competitorReportPdf";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(_request, { params }) {
  const { reportId } = await params;
  if (!isUuid(reportId)) {
    return NextResponse.json({ error: "Invalid report id" }, { status: 400 });
  }

  const result = await buildCompetitorPdfExportTarget({
    reportId,
    loadReportRow: async (id) => {
      const supabase = getServerSupabase();
      const { data, error } = await supabase
        .from("competitor_reports")
        .select("id,created_at,pdf_key")
        .eq("id", id)
        .maybeSingle();
      if (error) throw new Error(`competitor report pdf lookup failed (${error.code || "unknown"})`);
      return data || null;
    },
  });

  return NextResponse.json(result.body, {
    status: result.status,
    headers: { "Cache-Control": "no-store" },
  });
}

import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import { buildPdfExportTarget } from "@/lib/reportExport";
import { isUuid } from "@/lib/ids";

export const dynamic = "force-dynamic";

// P4.3: returns a presigned GET URL for reports.pdf_key. Same auth as every other
// route (the middleware requires a signed-in user); the URL is short-lived and the
// storage credentials never leave the server.
export async function GET(request, { params }) {
  const { jobId } = (await params) || {};
  if (!isUuid(jobId)) {
    return NextResponse.json({ error: "Invalid jobId" }, { status: 400 });
  }

  const { status, body } = await buildPdfExportTarget({
    jobId,
    loadReportRow: async (id) => {
      const supabase = getServerSupabase();
      const { data, error } = await supabase
        .from("reports")
        .select("id, job_id, pdf_key, created_at")
        .eq("job_id", id)
        .order("created_at", { ascending: false })
        .limit(1);
      if (error) throw new Error(error.message);
      return (data || [])[0] || null;
    },
  });

  return NextResponse.json(body, { status });
}

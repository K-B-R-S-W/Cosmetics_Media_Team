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
        .select("id, job_id, video_id, pdf_key, created_at")
        .eq("job_id", id)
        .order("created_at", { ascending: false })
        .limit(1);
      // RUN 11 / F-03: the handler logs this (with a request id) and returns a
      // fixed sentence. The PostgREST text stays inside the server log only.
      if (error) throw new Error(`PDF report row lookup failed (${error.code || "unknown"})`);
      const row = (data || [])[0] || null;
      if (!row || !row.video_id) return row;
      // RUN 7: the download name needs the uploaded file name. A missing video
      // row is not fatal: buildPdfExportTarget falls back to video-qc-report_...
      const { data: video } = await supabase
        .from("videos")
        .select("filename")
        .eq("id", row.video_id)
        .limit(1);
      return { ...row, filename: (video || [])[0]?.filename || null };
    },
  });

  return NextResponse.json(body, { status });
}

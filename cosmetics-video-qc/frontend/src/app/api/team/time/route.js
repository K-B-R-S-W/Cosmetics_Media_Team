import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import { refuseUnlessOwner, teamFailure } from "@/lib/team/ownerGuard";
import { loadTimeReport, parseRange, toCsv } from "@/lib/team/timeReport";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(request) {
  const refused = refuseUnlessOwner(request);
  if (refused) return refused;
  try {
    const params = new URL(request.url).searchParams;
    const range = parseRange(params.get("from"), params.get("to"));
    const rows = await loadTimeReport(getServerSupabase(), range, process.env.OWNER_EMAILS);
    if (params.get("format") === "csv") {
      return new NextResponse(toCsv(rows), {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="time-report-${range.from}-to-${range.to}.csv"`,
          "Cache-Control": "no-store",
        },
      });
    }
    return NextResponse.json({ rows });
  } catch (err) {
    return teamFailure(err, "team/time");
  }
}

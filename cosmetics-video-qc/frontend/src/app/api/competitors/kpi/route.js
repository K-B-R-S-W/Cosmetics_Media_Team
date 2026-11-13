import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { allAccountsFromCompetitors, buildSocialKpi, ownAccountsFromCompetitors, previousMonth, recentMonths } from "@/lib/socialKpi";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const DEFAULT_CADENCE = 5;

/**
 * P14 — the Social KPI view, read only.
 *
 * SCRAPED (public): month-end followers/subscribers from `competitor_profile_snapshots`
 * and the posts used for cadence and boost candidates. No `raw_json` is selected, and no
 * account is ever logged into.
 * IMPORTED (CSV): rows from `kpi_manual_metrics`, labelled separately in the response.
 */
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const now = new Date();
    const currentMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
    const month = /^\d{4}-\d{2}$/.test(searchParams.get("month") || "")
      ? searchParams.get("month")
      : `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
    const targetPerWeek = Number(searchParams.get("targetPerWeek")) || DEFAULT_CADENCE;
    const supabase = getServerSupabase();

    const [{ data: competitors, error: competitorError }, { data: snapshots }, { data: posts }, { data: imported }, { data: targets }] =
      await Promise.all([
        supabase.from("competitors").select("id,name,is_own").order("name"),
        supabase
          .from("competitor_profile_snapshots")
          .select("competitor_id,platform,captured_at,followers")
          .order("captured_at", { ascending: true })
          .limit(5000),
        supabase
          .from("competitor_posts")
          .select("id,competitor_name,platform,post_url,caption,posted_at,post_date,media_type,views,likes,comments,shares")
          .gte("posted_at", `${month}-01T00:00:00Z`)
          .order("posted_at", { ascending: false })
          .limit(2000),
        supabase
          .from("kpi_manual_metrics")
          .select("id,platform,account,metric,period_start,period_end,value,import_id")
          .order("period_start", { ascending: false })
          .limit(2000),
        supabase.from("kpi_targets").select("account,platform,metric,month,target").eq("month", `${month}-01`),
      ]);
    if (competitorError) throw new Error(`Failed to load competitors: ${competitorError.message}`);

    const namesById = new Map((competitors || []).map((row) => [String(row.id), row.name]));
    const withNames = (snapshots || []).map((row) => ({
      ...row,
      competitor_name: row.competitor_name || namesById.get(String(row.competitor_id)) || "",
    }));
    // P17: only OUR brands, once per name. The table is one row per platform+handle, so
    // mapping every row rendered each brand N times.
    const accounts = ownAccountsFromCompetitors(competitors || []);

    const rows = buildSocialKpi({
      accounts,
      snapshots: withNames,
      posts: posts || [],
      imported: imported || [],
      targets: targets || [],
      month,
      targetPerWeek,
      currentMonth,
    });

    // P20: a second view model with every brand (own + competitors), same maths.
    const compareRows = buildSocialKpi({
      accounts: allAccountsFromCompetitors(competitors || []),
      snapshots: withNames,
      posts: posts || [],
      imported: [],
      targets: targets || [],
      month,
      targetPerWeek,
      currentMonth,
    });

    return NextResponse.json({
      month,
      months: recentMonths(month, 3),
      previousMonth: previousMonth(month),
      targetPerWeek,
      rows,
      compareRows,
      ownAccounts: accounts.length,
      importCount: (imported || []).length,
      generatedAt: new Date().toISOString(),
    });
  } catch (error) {
    return internalError(error, { route: "competitors/kpi", extra: { rows: [] } });
  }
}

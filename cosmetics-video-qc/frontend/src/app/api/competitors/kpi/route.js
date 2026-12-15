import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { pagedRows } from "@/lib/pagedRows";
import { SECTION_SOCIAL, loadScope } from "@/lib/competitorScope";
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

    // The API caps every request at 1000 rows, so the big tables are paged: a single query
    // dropped the NEWEST snapshots once the table passed 1000 rows.
    const [{ data: competitors, error: competitorError }, snapshots, posts, imported, { data: targets }] =
      await Promise.all([
        supabase.from("competitors").select("id,name,is_own").order("name"),
        pagedRows(() => supabase
          .from("competitor_profile_snapshots")
          .select("competitor_id,platform,captured_at,followers")
          .order("captured_at", { ascending: true })
          .order("id", { ascending: true })),
        pagedRows(() => supabase
          .from("competitor_posts")
          .select("id,competitor_name,platform,post_url,caption,posted_at,post_date,media_type,views,likes,comments,shares")
          .gte("posted_at", `${month}-01T00:00:00Z`)
          .order("posted_at", { ascending: false })
          .order("id", { ascending: false })),
        // Imported metrics are optional: a missing table must not break the page.
        pagedRows(() => supabase
          .from("kpi_manual_metrics")
          .select("id,platform,account,metric,period_start,period_end,value,import_id")
          .order("period_start", { ascending: false })
          .order("id", { ascending: false })).catch(() => []),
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
    // A brand switched off (Active off, or the Social switch off) is hidden everywhere.
    const kpiScope = await loadScope(supabase).catch(() => null);
    const shownCompetitors = kpiScope
      ? (competitors || []).filter((row) => !kpiScope.isHidden(row.name, SECTION_SOCIAL))
      : (competitors || []);
    const accounts = ownAccountsFromCompetitors(shownCompetitors);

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
      accounts: allAccountsFromCompetitors(shownCompetitors),
      snapshots: withNames,
      posts: posts || [],
      imported: [],
      targets: targets || [],
      month,
      targetPerWeek,
      currentMonth,
    });

    // Non-direct brands stay in the compare view, tagged, and never take part in a rank.
    const compareWithTags = kpiScope
      ? compareRows.map((row) => ({ ...row, referenceOnly: kpiScope.isReferenceOnly(row.account, SECTION_SOCIAL) }))
      : compareRows;

    return NextResponse.json({
      month,
      months: recentMonths(month, 3),
      previousMonth: previousMonth(month),
      targetPerWeek,
      rows,
      compareRows: compareWithTags,
      ownAccounts: accounts.length,
      importCount: (imported || []).length,
      generatedAt: new Date().toISOString(),
    });
  } catch (error) {
    return internalError(error, { route: "competitors/kpi", extra: { rows: [] } });
  }
}

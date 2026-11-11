import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import { authorizeAdminRequest, consumeAdminAuthAttempt } from "@/lib/adminAuth";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const PLATFORMS = ["facebook", "instagram", "tiktok", "youtube"];

/**
 * P14 — the user-typed Forecast targets, admin-gated.
 *
 * `month` arrives as "2026-11" and is stored as the first day of that month. An empty
 * target deletes the row, so "no target" stays null instead of becoming 0.
 */
async function authorize(request, supabase) {
  return authorizeAdminRequest(request, {
    rateLimit: (attempt) => consumeAdminAuthAttempt(supabase, attempt),
  });
}

export async function POST(request) {
  const supabase = getServerSupabase();
  const gate = await authorize(request, supabase);
  if (!gate.ok) return NextResponse.json({ error: gate.error, retryAfter: gate.retryAfter }, { status: gate.status });

  try {
    const body = await request.json().catch(() => ({}));
    const account = String(body.account || "").trim();
    const platform = String(body.platform || "").toLowerCase();
    const metric = String(body.metric || "").trim();
    const month = String(body.month || "");
    if (!account || !metric) return NextResponse.json({ error: "An account and a metric are required" }, { status: 400 });
    if (!PLATFORMS.includes(platform)) return NextResponse.json({ error: "Unknown platform" }, { status: 400 });
    if (!/^\d{4}-\d{2}$/.test(month)) return NextResponse.json({ error: "The month must be YYYY-MM" }, { status: 400 });

    const rawTarget = body.target;
    const empty = rawTarget === null || rawTarget === undefined || String(rawTarget).trim() === "";
    if (empty) {
      const { error } = await supabase
        .from("kpi_targets")
        .delete()
        .eq("account", account)
        .eq("platform", platform)
        .eq("metric", metric)
        .eq("month", `${month}-01`);
      if (error) throw new Error(error.message);
      return NextResponse.json({ account, platform, metric, month, target: null });
    }

    const target = Number(String(rawTarget).replace(/[\s,]/g, ""));
    if (!Number.isFinite(target) || target < 0) {
      return NextResponse.json({ error: "The target must be a non-negative number" }, { status: 400 });
    }
    const { error } = await supabase.from("kpi_targets").upsert({
      account,
      platform,
      metric,
      month: `${month}-01`,
      target,
      updated_at: new Date().toISOString(),
    }, { onConflict: "account,platform,metric,month" });
    if (error) throw new Error(error.message);
    return NextResponse.json({ account, platform, metric, month, target });
  } catch (error) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}

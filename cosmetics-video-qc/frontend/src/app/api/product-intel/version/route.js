import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * A cheap change token for the Product Intel page.
 *
 * Three small queries, no table scans: the newest scan finish, the newest match
 * or review write, and the alias/rule edit times. The client polls this and
 * refreshes its cache only when the token changes.
 */
export async function GET() {
  try {
    const supabase = getServerSupabase();
    const [scan, match, rules] = await Promise.all([
      supabase
        .from("product_intel_store_scans")
        .select("finished_at")
        .order("finished_at", { ascending: false })
        .limit(1),
      supabase
        .from("product_intel_matches")
        .select("updated_at")
        .order("updated_at", { ascending: false })
        .limit(1),
      supabase
        .from("product_intel_exclusion_rules")
        .select("updated_at")
        .order("updated_at", { ascending: false })
        .limit(1),
    ]);
    for (const result of [scan, match, rules]) {
      if (result.error) throw result.error;
    }
    const parts = [
      scan.data?.[0]?.finished_at || "",
      match.data?.[0]?.updated_at || "",
      rules.data?.[0]?.updated_at || "",
    ];
    const version = parts.join("|");
    return NextResponse.json(
      { version },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    return internalError(error, { route: "product-intel/version" });
  }
}

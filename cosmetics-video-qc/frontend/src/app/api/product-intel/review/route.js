import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { isSystemDecision, isUndone } from "@/lib/productIntel/review.js";
import {
  buildReviewQueue,
  hydrateEvidenceByIds,
} from "@/lib/productIntel/data.js";
import { filterReviewRows, paginate } from "@/lib/productIntel/filters.js";
import { loadReviewData } from "@/lib/productIntel/server.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Review Queue.
 *
 * `view=pending` (the default) is the candidate queue. `view=decided` lists the
 * decisions the automatic rules made, so a reviewer can undo one. Counts per
 * reason are returned for the selected view, and both view totals are always
 * returned so the switch can show them.
 */
export async function GET(request) {
  try {
    const supabase = getServerSupabase();
    const params = new URL(request.url).searchParams;
    const view = params.get("view") === "decided" ? "decided" : "pending";

    const { matches, ownVariants, ownProducts, offers, stores, labels } =
      await loadReviewData(supabase, { view });
    const selected = matches.filter((match) =>
      view === "decided"
        ? isSystemDecision(match) && !isUndone(match)
        : String(match.state || "") === "pending",
    );

    const light = selected.map((match) => ({
      id: match.id,
      reason: match.reason,
      created_at: match.created_at,
      our_title: labels[String(match.own_variant_id)] || "",
      offer_title: labels[String(match.offer_id)] || "",
    }));
    const filtered = filterReviewRows(light, {
      reason: params.get("reason") || "",
      q: params.get("q") || "",
    });
    const pageMeta = paginate(
      filtered,
      params.get("page") || 1,
      params.get("pageSize") || 50,
    );
    const pageIds = new Set(pageMeta.rows.map((row) => String(row.id)));
    const pageMatches = selected.filter((match) => pageIds.has(String(match.id)));
    const rows = buildReviewQueue({
      matches: pageMatches,
      ownVariants,
      ownProducts,
      offers,
      stores,
      includeEvidence: false,
      includeDecided: view === "decided",
    });
    const evidence = await hydrateEvidenceByIds(
      supabase,
      rows.map((row) => row.id),
    );

    // Counts per reason for the dropdown, for the selected view only.
    const reasonCounts = {};
    for (const match of selected) {
      const reason = String(match.reason || "");
      if (!reason) continue;
      reasonCounts[reason] = (reasonCounts[reason] || 0) + 1;
    }

    return NextResponse.json({
      ...pageMeta,
      view,
      rows: rows.map((row) => ({ ...row, evidence: evidence[String(row.id)] || {} })),
      filter_options: {
        reasons: [...new Set([...Object.keys(reasonCounts), ...(params.get("reason") ? [params.get("reason")] : [])])],
        reason_counts: reasonCounts,
      },
      counts: {
        pending: matches.filter((match) => String(match.state || "") === "pending").length,
        decided_by_rules: matches.filter(
          (match) => isSystemDecision(match) && !isUndone(match),
        ).length,
      },
    });
  } catch (error) {
    return internalError(error, { route: "product-intel/review" });
  }
}

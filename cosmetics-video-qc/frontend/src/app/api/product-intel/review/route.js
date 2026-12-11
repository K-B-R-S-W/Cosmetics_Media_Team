import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { isSystemDecision, isUndone } from "@/lib/productIntel/review.js";
import {
  buildReviewQueue,
  hydrateMatchDetailByIds,
} from "@/lib/productIntel/data.js";
import { loadReviewMatch } from "@/lib/productIntel/server.js";
import { filterReviewRows, paginate } from "@/lib/productIntel/filters.js";
import { loadReviewData } from "@/lib/productIntel/server.js";
import { trustModeFrom } from "@/lib/productIntel/server.js";
import { computeDataVersion, readThroughSnapshot } from "@/lib/productIntel/snapshots.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * The reasons a person is actually asked about after the automatic rules ran.
 *
 * A below-threshold name, a different size, a different product form and a
 * different shade are DECIDED by a rule now, so they never reach the queue. What
 * is left is a barcode disagreement, an offer that maps to two own variants, and
 * a pair where one side states no size.
 */
const HUMAN_REASONS = new Set(["barcode_conflict", "ambiguous_name", "size_unknown"]);

/** The precise cause of a pending row, falling back to the legacy reason. */
function queueReason(match) {
  const detail = String(match.decision_detail || "");
  if (detail) return detail;
  const reason = String(match.reason || "");
  if (reason === "size_ambiguous") return "ambiguous_name";
  if (reason === "edition_unverified" || reason === "medium_name" || reason === "weak_name") {
    // Rows decided under the old model that no rule has re-decided yet.
    return "below_threshold";
  }
  return reason;
}

/**
 * Review Queue.
 *
 * `view=pending` (the default) is the short list a person must settle.
 * `view=decided` lists the decisions the automatic rules made, so a reviewer can
 * undo one. Counts per reason are returned for the selected view, and both view
 * totals are always returned so the switch can show them.
 *
 * The match set behind both views is read once per data_version and cached, so
 * paging, changing reason, searching or switching view costs no query. Only the
 * evidence for the rows actually rendered is fetched, per page, as before.
 */
export async function GET(request) {
  try {
    const supabase = getServerSupabase();
    const params = new URL(request.url).searchParams;
    // One match by id: a handful of single-row reads, only when asked for.
    const matchId = params.get("match");
    if (matchId) {
      const rows = buildReviewQueue({
        ...(await loadReviewMatch(supabase, matchId)),
        includeEvidence: true,
        anyState: true,
      });
      return NextResponse.json({ view: "match", rows, total: rows.length, page: 1, pages: 1 });
    }
    const view = params.get("view") === "decided" ? "decided" : "pending";

    const dataVersion = await computeDataVersion(supabase);
    // The two views hold DIFFERENT row sets (pending candidates versus rows a
    // rule already decided) and each needs the offers for its own set, so each
    // gets its own cached payload. They share the one mechanism.
    const stored = await readThroughSnapshot(supabase, {
      kind: view === "decided" ? "review_decided" : "review_pending",
      trustMode: trustModeFrom(),
      dataVersion,
      compute: async () => loadReviewData(supabase, { view }),
    });
    const { matches, ownVariants, ownProducts, offers, stores, labels } = stored.payload;

    const pendingAll = matches.filter((match) => String(match.state || "") === "pending");
    const humanPending = pendingAll.filter((match) => HUMAN_REASONS.has(queueReason(match)));

    const selected =
      view === "decided"
        ? matches.filter((match) => isSystemDecision(match) && !isUndone(match))
        : humanPending;

    // The light row carries the field the filter and the list actually use, so
    // filtering never has to re-derive the reason.
    const light = selected.map((match) => {
      const detail = queueReason(match);
      return {
        id: match.id,
        reason: detail,
        legacy_reason: match.reason,
        created_at: match.created_at,
        our_title: labels[String(match.own_variant_id)] || "",
        offer_title: labels[String(match.offer_id)] || "",
      };
    });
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
    // `review_note`, `decision_detail` and `evidence` are read for THESE rows
    // only. The list loaders no longer carry them, because paying for them on
    // every row of a 57,582-row table to render 50 was most of the waste.
    const detail = await hydrateMatchDetailByIds(supabase, [...pageIds]);
    const pageMatches = selected
      .filter((match) => pageIds.has(String(match.id)))
      .map((match) => ({ ...match, ...(detail[String(match.id)] || {}) }));
    const rows = buildReviewQueue({
      matches: pageMatches,
      ownVariants,
      ownProducts,
      offers,
      stores,
      includeEvidence: true,
      includeDecided: view === "decided",
    });

    // Counts per reason for the dropdown, for the selected view only.
    const reasonCounts = {};
    for (const match of selected) {
      const reason = queueReason(match);
      if (!reason) continue;
      reasonCounts[reason] = (reasonCounts[reason] || 0) + 1;
    }

    // A short summary of the newest automatic decisions, so an empty queue can
    // say what the rules settled instead of showing nothing.
    const decided = matches.filter((match) => isSystemDecision(match) && !isUndone(match));
    const recentDecisions = {};
    for (const match of decided.slice(0, 500)) {
      const detail = String(match.decision_detail || match.reason || "");
      if (detail) recentDecisions[detail] = (recentDecisions[detail] || 0) + 1;
    }

    return NextResponse.json({
      ...pageMeta,
      view,
      rows,
      filter_options: {
        reasons: [...new Set([...Object.keys(reasonCounts), ...(params.get("reason") ? [params.get("reason")] : [])])],
        reason_counts: reasonCounts,
      },
      counts: {
        pending: humanPending.length,
        pending_all_states: pendingAll.length,
        decided_by_rules: decided.length,
      },
      recent_decisions: recentDecisions,
      data_version: dataVersion,
      served_from: stored.source,
    });
  } catch (error) {
    return internalError(error, { route: "product-intel/review" });
  }
}

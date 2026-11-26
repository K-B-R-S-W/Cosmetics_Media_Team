import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import {
  buildReviewQueue,
  hydrateEvidenceByIds,
} from "@/lib/productIntel/data.js";
import { filterReviewRows, paginate } from "@/lib/productIntel/filters.js";
import { loadReviewData } from "@/lib/productIntel/server.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(request) {
  try {
    const supabase = getServerSupabase();
    const params = new URL(request.url).searchParams;

    // Filter input needs only these four columns per pending match.
    const { pending, ownVariants, ownProducts, offers, stores, labels } =
      await loadReviewData(supabase);
    const light = pending.map((match) => ({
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
    const pageMatches = pending.filter((match) => pageIds.has(String(match.id)));
    const rows = buildReviewQueue({
      matches: pageMatches,
      ownVariants,
      ownProducts,
      offers,
      stores,
      includeEvidence: false,
    });
    const evidence = await hydrateEvidenceByIds(
      supabase,
      rows.map((row) => row.id),
    );
    return NextResponse.json({
      ...pageMeta,
      rows: rows.map((row) => ({ ...row, evidence: evidence[String(row.id)] || {} })),
      filter_options: {
        reasons: [...new Set(pending.map((match) => match.reason))].filter(Boolean),
      },
    });
  } catch (error) {
    return internalError(error, { route: "product-intel/review" });
  }
}

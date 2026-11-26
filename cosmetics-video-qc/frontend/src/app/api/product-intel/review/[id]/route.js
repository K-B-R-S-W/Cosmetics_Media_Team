import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { getServerSupabase } from "@/lib/supabaseServer";
import { buildDecision } from "@/lib/productIntel/review.js";
import { bumpEpoch } from "@/lib/productIntel/epoch.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function POST(request, { params }) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const { id } = await params;
    const body = await request.json().catch(() => ({}));
    const supabase = getServerSupabase();
    const { data: match, error } = await supabase
      .from("product_intel_matches")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    if (!match) return NextResponse.json({ error: "Match not found" }, { status: 404 });

    let decision;
    try {
      decision = buildDecision({
        match,
        decision: body.decision,
        reviewerId: user.id,
        note: body.note || null,
        previousState: body.previousState || null,
        previousConfidence: body.previousConfidence || null,
      });
    } catch {
      return NextResponse.json({ error: "Invalid review decision" }, { status: 400 });
    }

    const { data: updated, error: updateError } = await supabase
      .from("product_intel_matches")
      .update(decision.matchUpdate)
      .eq("id", match.id)
      .select("*");
    if (updateError) throw updateError;
    const { data: audit, error: auditError } = await supabase
      .from("product_intel_review_decisions")
      .insert(decision.audit)
      .select("*");
    if (auditError) throw auditError;
    // A decision rewrites a match without a scan, so bump the shared epoch.
    // Failure here must not undo a decision that was already stored.
    await bumpEpoch(supabase, "review_decision");
    return NextResponse.json({ match: updated?.[0] || null, audit: audit?.[0] || null });
  } catch (error) {
    return internalError(error, { route: "product-intel/review/[id]" });
  }
}

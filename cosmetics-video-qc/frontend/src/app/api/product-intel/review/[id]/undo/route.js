import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { getServerSupabase } from "@/lib/supabaseServer";
import { bumpEpoch } from "@/lib/productIntel/epoch.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Undo one automatic decision.
 *
 * The match returns to pending, a human audit row is written, and the audit row
 * for the original system decision is stamped `undone_at`. The rules read that
 * stamp, so the pair is never decided automatically again. Only a decision made
 * by a rule can be undone here; a human decision is never touched.
 */
export async function POST(request, { params }) {
  try {
    const user = await getCurrentUser();
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const { id } = await params;
    const supabase = getServerSupabase();
    const { data: match, error } = await supabase
      .from("product_intel_matches")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    if (!match) return NextResponse.json({ error: "Match not found" }, { status: 404 });
    if (!match.system_rule) {
      return NextResponse.json(
        { error: "Only a decision made by a rule can be undone here" },
        { status: 400 },
      );
    }

    const now = new Date().toISOString();
    const previous = {
      state: match.state,
      confidence: match.confidence,
      reason: match.reason,
      system_rule: match.system_rule,
    };
    const { error: updateError } = await supabase
      .from("product_intel_matches")
      .update({
        state: "pending",
        reason: "re_review",
        system_rule: null,
        review_note: `Undone by a reviewer; was ${previous.system_rule}`,
        reviewed_by: user.id,
        reviewed_at: now,
        updated_at: now,
      })
      .eq("id", match.id);
    if (updateError) throw updateError;

    // The human audit row records who undid it, and the system rows for this
    // pair are stamped so the rules skip them from now on.
    const { data: audit, error: auditError } = await supabase
      .from("product_intel_review_decisions")
      .insert({
        match_id: match.id,
        decision: "undo",
        previous_state: previous.state,
        evidence_snapshot: match.evidence || {},
        reviewer_id: user.id,
        reviewer_kind: "human",
        note: "Undo a decision made by a rule",
        undone_at: now,
      })
      .select("*");
    if (auditError) throw auditError;

    const { error: stampError } = await supabase
      .from("product_intel_review_decisions")
      .update({ undone_at: now })
      .eq("match_id", match.id)
      .eq("reviewer_kind", "system")
      .is("undone_at", null);
    if (stampError) throw stampError;

    await bumpEpoch(supabase, "review:undo_rule_decision");
    return NextResponse.json({
      match: { ...match, state: "pending", reason: "re_review", system_rule: null },
      audit: audit?.[0] || null,
    });
  } catch (error) {
    return internalError(error, { route: "product-intel/review/[id]/undo" });
  }
}

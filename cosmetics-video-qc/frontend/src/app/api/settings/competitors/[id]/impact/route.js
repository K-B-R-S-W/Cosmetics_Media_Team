import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { impact } from "@/lib/competitorPurge";
import { isUuid } from "@/lib/ids";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/** What deleting this competitor would remove (read-only; feeds the confirmation dialog). */
export async function GET(_request, { params }) {
  try {
    const id = String((await params)?.id || "").trim();
    if (!isUuid(id)) {
      return NextResponse.json({ error: "Invalid competitor id" }, { status: 400 });
    }
    const result = await impact(getServerSupabase(), id);
    if (!result) return NextResponse.json({ error: "Competitor not found" }, { status: 404 });
    return NextResponse.json(result);
  } catch (err) {
    return internalError(err, { route: "settings/competitors/id/impact" });
  }
}

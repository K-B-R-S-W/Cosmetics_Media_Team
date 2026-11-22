import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { createSupabaseCompetitorStore } from "@/lib/competitorStore";
import { isUuid } from "@/lib/ids";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * P4.4: explicit removal of ONE competitor row.
 *
 * The POST route is upsert-only, so this is the only way a competitor leaves
 * the table. Nothing else is touched (no cascade, no table or column dropped).
 */
export async function DELETE(_request, { params }) {
  try {
    const id = String((await params)?.id || "").trim();
    if (!isUuid(id)) {
      return NextResponse.json({ error: "Invalid competitor id" }, { status: 400 });
    }

    const store = createSupabaseCompetitorStore(getServerSupabase());
    const result = await store.remove(id);
    return NextResponse.json({ success: true, ...result });
  } catch (err) {
    return internalError(err, { route: "settings/competitors/id" });
  }
}

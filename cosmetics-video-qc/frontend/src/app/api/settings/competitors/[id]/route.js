import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { purge } from "@/lib/competitorPurge";
import { isUuid } from "@/lib/ids";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Delete ONE tracked competitor and ALL of its data (posts, ads, snapshots, KPI rows,
 * and its Product Intel store with every scan, offer and match).
 *
 * Queued and running work for the brand is stopped first, then one database function
 * (migration 072) deletes everything in a single transaction, so a failure leaves the
 * data untouched. Own brands keep the old behaviour: only their row is removed.
 *
 * The page asks for confirmation (listing what will go) before it calls this route.
 */
export async function DELETE(_request, { params }) {
  try {
    const id = String((await params)?.id || "").trim();
    if (!isUuid(id)) {
      return NextResponse.json({ error: "Invalid competitor id" }, { status: 400 });
    }
    const result = await purge(getServerSupabase(), id);
    if (result.notFound) {
      // Already gone (a second click, or another tab deleted it): not an error.
      return NextResponse.json({ success: true, deleted: 0, id });
    }
    return NextResponse.json({ success: true, id, ...result });
  } catch (err) {
    return internalError(err, { route: "settings/competitors/id" });
  }
}

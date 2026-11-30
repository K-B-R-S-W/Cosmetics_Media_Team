import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { getServerSupabase } from "@/lib/supabaseServer";
import { listSeeds, seedCounts, setSeedActive, listItems } from "@/lib/trends/items.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/** Settings -> Trends sources: the seed list with per-seed counts. */
export async function GET() {
  try {
    const supabase = getServerSupabase();
    const [seeds, items] = await Promise.all([listSeeds(supabase), listItems(supabase, { limit: 5000 })]);
    const counts = seedCounts(items);
    return NextResponse.json({
      seeds: seeds.map((seed) => ({
        ...seed,
        counts: counts[seed.term] || { found: 0, hidden: 0, shortlisted: 0 },
      })),
    });
  } catch (error) {
    return internalError(error, { route: "trends/seeds" });
  }
}

/** Toggle one source on or off. The term and kind are immutable. */
export async function PATCH(request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const body = await request.json().catch(() => ({}));
    const seedId = Number(body.seedId);
    if (!Number.isInteger(seedId) || seedId <= 0) {
      return NextResponse.json({ error: "seedId is required" }, { status: 400 });
    }
    if (typeof body.isActive !== "boolean") {
      return NextResponse.json({ error: "isActive must be true or false" }, { status: 400 });
    }

    const supabase = getServerSupabase();
    const row = await setSeedActive(supabase, seedId, body.isActive);
    if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ seed: row });
  } catch (error) {
    return internalError(error, { route: "trends/seeds" });
  }
}

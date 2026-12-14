import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { getServerSupabase } from "@/lib/supabaseServer";
import { latestMusicRun, listMusic } from "@/lib/trends/musicDb.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Latest Music: every stored song plus the newest refresh job. The page reads only from
 * the database (never YouTube live), so quota and egress stay low.
 */
export async function GET() {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const supabase = getServerSupabase();
    const [items, run] = await Promise.all([listMusic(supabase), latestMusicRun(supabase)]);
    return NextResponse.json({ items, run });
  } catch (error) {
    return internalError(error, { route: "trends/music" });
  }
}

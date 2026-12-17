import { NextResponse } from "next/server";
import { accessFromRequest } from "@/lib/access";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { getServerSupabase } from "@/lib/supabaseServer";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * One "the site is open" report. Best effort: a missing table or a database outage
 * must never surface as an error in the app, so every outcome answers 200.
 * The user id comes from the session; the request body is not read.
 */
export async function POST(request) {
  if (accessFromRequest(request)?.owner) return NextResponse.json({ recorded: false });
  try {
    const user = await getCurrentUser();
    if (!user?.id) return NextResponse.json({ recorded: false });
    const { error } = await getServerSupabase().rpc("record_user_activity", { p_user: user.id });
    return NextResponse.json({ recorded: !error });
  } catch {
    return NextResponse.json({ recorded: false });
  }
}

import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import { refuseUnlessOwner, teamFailure } from "@/lib/team/ownerGuard";
import { writeSwitch } from "@/lib/team/users";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function PUT(request) {
  const refused = refuseUnlessOwner(request);
  if (refused) return refused;
  try {
    const body = await request.json().catch(() => ({}));
    await writeSwitch(getServerSupabase(), body?.enabled);
    return NextResponse.json({ success: true, enabled: body.enabled });
  } catch (err) {
    return teamFailure(err, "team/access");
  }
}

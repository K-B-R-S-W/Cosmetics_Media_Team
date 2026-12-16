import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { refuseUnlessOwner, teamFailure } from "@/lib/team/ownerGuard";
import { describeUser, invitePerson, listAllUsers, readSwitch } from "@/lib/team/users";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(request) {
  const refused = refuseUnlessOwner(request);
  if (refused) return refused;
  try {
    const supabase = getServerSupabase();
    const [users, enabled] = await Promise.all([listAllUsers(supabase), readSwitch(supabase)]);
    const rows = users
      .map((user) => describeUser(user, process.env.OWNER_EMAILS))
      .sort((a, b) => Number(b.owner) - Number(a.owner) || a.email.localeCompare(b.email));
    return NextResponse.json({ users: rows, enabled });
  } catch (err) {
    return internalError(err, { route: "team/users GET" });
  }
}

export async function POST(request) {
  const refused = refuseUnlessOwner(request);
  if (refused) return refused;
  try {
    const body = await request.json().catch(() => ({}));
    await invitePerson(getServerSupabase(), body || {});
    return NextResponse.json({ success: true });
  } catch (err) {
    return teamFailure(err, "team/users POST");
  }
}

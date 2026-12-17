import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import { refuseUnlessOwner, teamFailure } from "@/lib/team/ownerGuard";
import { updatePerson } from "@/lib/team/users";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function PATCH(request, { params }) {
  const refused = refuseUnlessOwner(request);
  if (refused) return refused;
  try {
    const { id } = await params;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(id))) {
      return NextResponse.json({ error: "Invalid user id" }, { status: 400 });
    }
    const body = await request.json().catch(() => ({}));
    await updatePerson(getServerSupabase(), id, body, process.env.OWNER_EMAILS);
    return NextResponse.json({ success: true });
  } catch (err) {
    return teamFailure(err, "team/users PATCH");
  }
}

import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { stopCheckRunHandler } from "@/lib/checkRunStop";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function POST(_request, { params }) {
  try {
    const { runId } = await params;
    const user = await getCurrentUser();
    const supabase = getServerSupabase();
    const result = await stopCheckRunHandler({ runId, user, supabase });
    return NextResponse.json(result.body, { status: result.status });
  } catch (error) {
    console.error("[competitors/check/stop] unexpected failure:", error);
    return NextResponse.json({ error: "Could not stop the check" }, { status: 500 });
  }
}

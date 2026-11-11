import { NextResponse } from "next/server";
import { getServerSupabase } from "@/lib/supabaseServer";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { normaliseAiFindersState, isValidAiFindersState, QC_AI_FINDINGS_KEY } from "@/lib/qcAiFindings";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const SETTINGS_KEY = QC_AI_FINDINGS_KEY;

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const supabase = getServerSupabase();
  const { data, error } = await supabase
    .from("settings")
    .select("value")
    .eq("key", SETTINGS_KEY)
    .maybeSingle();
  if (error) return NextResponse.json({ error: `Failed to read AI finders setting: ${error.message}` }, { status: 500 });
  return NextResponse.json({ state: normaliseAiFindersState(data?.value) });
}

export async function POST(request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  let body;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const state = body?.state;
  if (!isValidAiFindersState(state)) {
    return NextResponse.json({ error: 'state must be "on" or "off"' }, { status: 400 });
  }

  const supabase = getServerSupabase();
  const { error } = await supabase.from("settings").upsert({
    key: SETTINGS_KEY,
    value: state,
    description: "Team-wide AI review finders switch (on/off)",
    updated_at: new Date().toISOString(),
  }, { onConflict: "key" });
  if (error) return NextResponse.json({ error: `Failed to save AI finders setting: ${error.message}` }, { status: 500 });

  console.info("qc_ai_findings changed", { state, userId: user.id, email: user.email || null });
  return NextResponse.json({ state });
}

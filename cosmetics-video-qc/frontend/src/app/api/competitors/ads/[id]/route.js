import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";
import { detailPayload } from "@/lib/adDetailsResponse";
import { isUuid } from "@/lib/ids";

export const dynamic = "force-dynamic";
export const revalidate = 0;
export const maxDuration = 30;

/**
 * P28 — the full ad row for one id, loaded when the Details dialog opens.
 * The list route deliberately omits raw_json/creative_urls.
 */
export async function GET(request, context) {
  try {
    const params = context?.params ? await context.params : {};
    const id = String(params?.id || "").trim();
    if (!isUuid(id)) return NextResponse.json({ error: "Invalid ad id" }, { status: 400 });

    const supabase = getServerSupabase();
    const { data, error } = await supabase
      .from("competitor_ads")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (error) throw new Error(`Failed to load the ad: ${error.message}`);

    const payload = detailPayload(data);
    return NextResponse.json(payload.body, { status: payload.status });
  } catch (err) {
    return internalError(err, { route: "competitors/ads/id" });
  }
}

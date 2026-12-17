import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { accessFromRequest, can } from "@/lib/access";
import { getServerSupabase } from "@/lib/supabaseServer";
import {
  normalizeWeekday,
  scheduleStatus,
  scheduleValueAfterSave,
} from "@/lib/competitorSchedule";
import { readCompetitorSchedule, writeCompetitorSchedule } from "@/lib/competitorScheduleServer";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET() {
  try {
    const supabase = getServerSupabase();
    const loaded = await readCompetitorSchedule(supabase);
    if (loaded.error) {
      return internalError(new Error(loaded.error), { route: "competitors/schedule" });
    }
    return NextResponse.json({ schedule: loaded.status, saved: loaded.saved });
  } catch (err) {
    return internalError(err, { route: "competitors/schedule" });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const weekday = normalizeWeekday(body.weekday);
    if (weekday === null) {
      return NextResponse.json({ error: "Choose a valid weekday" }, { status: 400 });
    }
    const supabase = getServerSupabase();
    const loaded = await readCompetitorSchedule(supabase);
    if (loaded.error) {
      return internalError(new Error(loaded.error), { route: "competitors/schedule" });
    }

    const value = scheduleValueAfterSave({
      current: loaded.value || {},
      enabled: body.enabled === true,
      weekday,
      scanOrganic: body.scanOrganic !== false,
      scanAds: body.scanAds === true,
      scanProfiles: body.scanProfiles === true,
      // The Product Intel flag belongs to another department: keep what is stored.
      scanProductIntel: can(accessFromRequest(request), "product_intel")
        ? body.scanProductIntel === true
        : loaded.status.scanProductIntel === true,
      days: body.days,
      now: Date.now(),
    });
    await writeCompetitorSchedule(supabase, value);
    return NextResponse.json({
      success: true,
      schedule: scheduleStatus(value),
      saved: true,
    });
  } catch (err) {
    return internalError(err, { route: "competitors/schedule" });
  }
}

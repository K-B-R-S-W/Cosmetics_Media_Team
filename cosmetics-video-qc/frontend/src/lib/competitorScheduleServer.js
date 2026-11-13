import {
  COMPETITOR_SCHEDULE_KEY,
  normalizeScheduleValue,
  scheduleStatus,
} from "./competitorSchedule.js";

export async function readCompetitorSchedule(supabase) {
  const { data, error } = await supabase
    .from("settings")
    .select("value, updated_at")
    .eq("key", COMPETITOR_SCHEDULE_KEY)
    .maybeSingle();
  if (error) {
    return {
      value: null,
      normalized: normalizeScheduleValue(null),
      status: scheduleStatus(null),
      saved: false,
      error: error.message,
    };
  }
  const raw = data && typeof data.value === "object" && !Array.isArray(data.value) ? data.value : null;
  return {
    value: raw,
    normalized: normalizeScheduleValue(raw),
    status: scheduleStatus(raw),
    saved: Boolean(raw),
    error: null,
  };
}

export async function writeCompetitorSchedule(supabase, value, now = Date.now()) {
  const timestamp = new Date(Number(now)).toISOString();
  const { error } = await supabase
    .from("settings")
    .upsert({
      key: COMPETITOR_SCHEDULE_KEY,
      value,
      description: "Daily competitor scan schedule and last enqueue times",
      updated_at: timestamp,
    }, { onConflict: "key" });
  if (error) throw new Error(error.message);
}

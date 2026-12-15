/**
 * The scheduled Product Intel scan, separated from the cron route so it can be unit
 * tested. Off unless the schedule's "Product Intel" box is ticked. When due it queues ONE
 * tracked scan over every enabled competitor store (non-direct stores are still scanned:
 * they are only left out of the calculations), then stamps its slot.
 */
import { buildDueProductIntelRun, normalizeScheduleValue, scheduleValueAfterRun } from "./competitorSchedule.js";
import { enqueueScan } from "./productIntel/scanQueue.js";

export async function enqueueDueProductIntel({ supabase, value, now = Date.now(), enqueue = enqueueScan } = {}) {
  const schedule = normalizeScheduleValue(value);
  const decision = buildDueProductIntelRun(schedule, now);
  if (!decision) return { enqueued: 0, reason: "not_due", value: schedule };

  const { data: stores, error } = await supabase
    .from("product_intel_stores")
    .select("id,is_own,is_enabled")
    .eq("is_enabled", true);
  if (error) throw new Error(error.message);
  const storeIds = (stores || []).filter((store) => !store.is_own).map((store) => String(store.id));
  if (!storeIds.length) return { enqueued: 0, reason: "no_enabled_stores", value: schedule };

  let result;
  try {
    result = await enqueue({ supabase, userId: null, storeIds, mode: "tracked", scope: "tracked" });
  } catch (err) {
    // Not queued: leave the slot open so a later tick on the same day can retry.
    console.error("[product-intel cron] enqueue failed:", err);
    return { enqueued: 0, reason: "enqueue_failed", value: schedule };
  }
  const nextValue = scheduleValueAfterRun(schedule, decision, now);
  const { error: saveError } = await supabase
    .from("settings")
    .upsert({ key: "competitor_schedule", value: nextValue }, { onConflict: "key" });
  if (saveError) throw new Error(saveError.message);
  return { enqueued: 1, scanId: result?.scan?.id || null, jobs: result?.jobs_created ?? null, reason: "enqueued", value: nextValue };
}

import { HEARTBEAT_STALE_MS, heartbeatTimestampMs } from "./healthContract.js";

export const WORKER_HEARTBEAT_KEY = "__system_worker_heartbeat";

export function heartbeatIsFresh(heartbeatRow, now = Date.now()) {
  const timestamp = heartbeatTimestampMs(heartbeatRow);
  if (!Number.isFinite(timestamp)) return false;
  const age = now - timestamp;
  return age >= 0 && age <= HEARTBEAT_STALE_MS;
}

/**
 * Read-only guard used before a Fly start. Any read failure is treated as "not
 * fresh" so the queue wake still has a chance to start the machine.
 */
export async function hasFreshWorkerHeartbeat(supabase, now = Date.now()) {
  try {
    const { data, error } = await supabase
      .from("settings")
      .select("key, value, updated_at")
      .eq("key", WORKER_HEARTBEAT_KEY)
      .maybeSingle();
    if (error) return false;
    return heartbeatIsFresh(data, now);
  } catch {
    return false;
  }
}

export const STARTING_NOTE_DELAY_MS = 10_000;
export const STARTING_NOTE_TEXT = "Starting the analyzerâ€¦ this can take up to a minute.";

export function onDemandWorkerEnabled(value) {
  return String(value ?? "").trim().toLowerCase() === "on";
}

/**
 * Server-side provider switch. ON_DEMAND_WAKE is authoritative; when it is
 * unset the old NEXT_PUBLIC_ON_DEMAND_WORKER=on still selects the local
 * provider. An unknown explicit value fails safe to off.
 */
export function onDemandWakeProvider(env = {}) {
  const raw = String(env.ON_DEMAND_WAKE ?? "").trim().toLowerCase();
  if (raw === "off" || raw === "local" || raw === "fly") return raw;
  if (raw) return "off";
  return onDemandWorkerEnabled(env.NEXT_PUBLIC_ON_DEMAND_WORKER) ? "local" : "off";
}

export function onDemandWorkerActive(env = {}) {
  return onDemandWakeProvider(env) !== "off";
}

export function shouldShowStartingNote({ enabled, queued, since, now = Date.now() }) {
  if (!enabled || !queued || !since) return false;
  const started = new Date(since).getTime();
  if (!Number.isFinite(started)) return false;
  return now - started > STARTING_NOTE_DELAY_MS;
}

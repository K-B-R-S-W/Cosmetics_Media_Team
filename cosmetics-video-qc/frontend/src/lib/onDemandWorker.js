export const STARTING_NOTE_DELAY_MS = 10_000;
export const STARTING_NOTE_TEXT = "Starting the analyzer… this can take up to a minute.";

export function onDemandWorkerEnabled(value) {
  return String(value ?? "").trim().toLowerCase() === "on";
}

export function shouldShowStartingNote({ enabled, queued, since, now = Date.now() }) {
  if (!enabled || !queued || !since) return false;
  const started = new Date(since).getTime();
  if (!Number.isFinite(started)) return false;
  return now - started > STARTING_NOTE_DELAY_MS;
}

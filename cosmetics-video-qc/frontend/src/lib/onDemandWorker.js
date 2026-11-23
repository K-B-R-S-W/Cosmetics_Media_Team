export const STARTING_NOTE_DELAY_MS = 10_000;
export const STARTING_NOTE_TEXT = "Starting the analyzer… this can take up to a minute.";

export function onDemandWorkerEnabled(value) {
  return String(value ?? "").trim().toLowerCase() === "on";
}

/**
 * Server-side provider switch. ON_DEMAND_WAKE is authoritative; when it is
 * unset the old NEXT_PUBLIC_ON_DEMAND_WORKER=on still selects the local
 * provider (documented fallback, kept so existing deployments keep working
 * while it is migrated off the NEXT_PUBLIC_ prefix).
 */
export function onDemandWakeProvider(env = {}) {
  const raw = String(env.ON_DEMAND_WAKE ?? "").trim().toLowerCase();
  if (raw === "off" || raw === "local" || raw === "fly") return raw;
  if (raw) return "off";
  return onDemandWorkerEnabled(legacyOnDemandFlag(env)) ? "local" : "off";
}

/**
 * RUN 11 / F-19: the server-only name, with the NEXT_PUBLIC_ form as a fallback.
 *
 * This flag only decides whether the on-demand UI is shown; it never reaches the
 * browser, so the NEXT_PUBLIC_ prefix on the old name was misleading. ON_DEMAND_WORKER
 * wins; the old name is read only when the new one is unset.
 */
export function legacyOnDemandFlag(env = {}) {
  const explicit = String(env.ON_DEMAND_WORKER ?? "").trim();
  if (explicit) return explicit;
  return env.NEXT_PUBLIC_ON_DEMAND_WORKER;
}

export function onDemandWorkerActive(env = {}) {
  return onDemandWakeProvider(env) !== "off";
}

/**
 * A warning for the health response when the Fly provider is selected but its
 * server-only settings are missing or still the documentation placeholders.
 * Never includes the values themselves.
 */
export function onDemandWakeWarning(env = {}) {
  if (onDemandWakeProvider(env) !== "fly") return null;
  const names = ["FLY_API_TOKEN", "FLY_APP_NAME", "FLY_WORKER_MACHINE_ID"];
  const missing = names.filter((name) => {
    const value = String(env[name] ?? "").trim();
    return !value || /^<.*>$/.test(value);
  });
  return missing.length
    ? `Fly wake is not configured: set ${missing.join(", ")} on Vercel and remove them from local env files.`
    : null;
}

export function shouldShowStartingNote({ enabled, queued, since, now = Date.now() }) {
  if (!enabled || !queued || !since) return false;
  const started = new Date(since).getTime();
  if (!Number.isFinite(started)) return false;
  return now - started > STARTING_NOTE_DELAY_MS;
}

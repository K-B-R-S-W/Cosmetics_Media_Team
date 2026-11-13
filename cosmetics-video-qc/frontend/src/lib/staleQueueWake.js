import { wakeWorkerSafely } from "./wakeWorker.js";
import {
  WAKE_ATTEMPT_LIMIT,
  WAKE_ATTEMPT_SPACING_MS,
  createMemoryWakeAttemptStore,
} from "./wakeAttemptStore.js";

export const STALE_QUEUE_WAKE_MS = 30_000;

const defaultAttemptStore = createMemoryWakeAttemptStore();

export function shouldWakeForStaleQueue({ enabled, status, queuedAt, now = Date.now() }) {
  if (!enabled || status !== "queued" || !queuedAt) return false;
  const started = new Date(queuedAt).getTime();
  if (!Number.isFinite(started)) return false;
  return now - started > STALE_QUEUE_WAKE_MS;
}

export async function wakeIfStaleQueue({
  enabled,
  status,
  queuedAt,
  source,
  id,
  now = Date.now(),
  wake = wakeWorkerSafely,
  attemptStore = defaultAttemptStore,
  isHeartbeatFresh = null,
  logger = console,
}) {
  if (!shouldWakeForStaleQueue({ enabled, status, queuedAt, now })) {
    return { woken: false, reason: "not_stale" };
  }
  if (!source || !id) {
    return { woken: false, reason: "missing_row_id" };
  }
  // A fresh heartbeat means a worker is already alive. Starting another one is
  // harmless on Fly, but it is a pointless API call, so skip it before it
  // spends one of the per-row wake attempts.
  if (typeof isHeartbeatFresh === "function") {
    try {
      if (await isHeartbeatFresh()) return { woken: false, reason: "heartbeat_fresh" };
    } catch {
      // A read failure falls through to the guarded wake.
    }
  }

  let claim;
  try {
    claim = await attemptStore.claim({
      source,
      id,
      now,
      limit: WAKE_ATTEMPT_LIMIT,
      spacingMs: WAKE_ATTEMPT_SPACING_MS,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn?.(`stale queue wake attempt store failed: ${message}`);
    // Fail closed: an unguarded wake could bill on every poll.
    return { woken: false, reason: "attempt_store_error", error: message };
  }

  if (!claim?.allowed) {
    const reason = claim?.reason === "limit"
      ? "wake_limit_reached"
      : claim?.reason === "spacing"
        ? "wake_spacing"
        : "wake_not_claimed";
    return { woken: false, reason, attempts: claim?.attempts ?? null };
  }

  try {
    const result = await wake({ source, id });
    return { woken: true, result, attempts: claim.attempts };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn?.(`stale queue wake failed: ${message}`);
    return { woken: false, error: message, attempts: claim.attempts };
  }
}

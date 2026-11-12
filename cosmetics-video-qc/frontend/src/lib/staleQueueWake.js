import { wakeWorkerSafely } from "./wakeWorker.js";

export const STALE_QUEUE_WAKE_MS = 30_000;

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
  logger = console,
}) {
  if (!shouldWakeForStaleQueue({ enabled, status, queuedAt, now })) {
    return { woken: false, reason: "not_stale" };
  }
  try {
    const result = await wake({ source, id });
    return { woken: true, result };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn?.(`stale queue wake failed: ${message}`);
    return { woken: false, error: message };
  }
}

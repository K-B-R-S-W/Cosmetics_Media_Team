/**
 * The Product Intel banner, from real rows only.
 *
 * The old banner said "The worker is running another job" whenever the shared
 * heartbeat was fresh. It showed while the worker was online and this was the
 * only scan, because nothing compared the running job id with this scan's jobs.
 *
 * The states now are:
 *   waiting       a store is inside the Retry-After cooldown (absolute time)
 *   running       the worker is fresh AND the running job is one of this scan's
 *   not_started   the wake was disabled or failed; the rows stay queued
 *   queued_behind a DIFFERENT job id is provably running on the worker
 *   waking        a start was requested but the heartbeat has not arrived
 *   queued        no wake result and no heartbeat: waiting for a worker
 *   null          nothing is queued or running (the header says Idle)
 */
import { cooldownOfStore, formatClock } from "./rateLimit.js";
import { PHASE_LABELS, phaseText } from "./scanUi.js";

const ACTIVE = new Set(["queued", "running"]);
const KIND_LABELS = {
  job: "analysis",
  analysis: "analysis",
  scraper: "scrape",
  scrape: "scrape",
  competitor_check: "competitor check",
  product_intel: "Product Intel store",
};

export function scanIsLive(scan, stores = []) {
  if (scan && ACTIVE.has(String(scan.status || ""))) return true;
  return (stores || []).some((row) => ACTIVE.has(String(row.status || "")));
}

function wakeDidNotStart(wake) {
  if (!wake) return false;
  return (
    wake.enabled === false
    || wake.reason === "disabled"
    || wake.reason === "failed"
  );
}

function waitingStoreOf(stores, now) {
  for (const row of stores || []) {
    const cooldown = cooldownOfStore(row);
    if (cooldown && cooldown.until > now) return { row, cooldown };
    const until = Date.parse(row?.progress?.waiting_until || "");
    if (Number.isFinite(until) && until > now) {
      return { row, cooldown: { until, retry_at: new Date(until).toISOString() } };
    }
  }
  return null;
}

export function scanBannerState({
  scan = null,
  stores = [],
  worker = null,
  wake = null,
  jobs = [],
  now = Date.now(),
} = {}) {
  if (!scanIsLive(scan, stores)) return null;

  const fresh = worker?.heartbeat_fresh === true;
  const kind = worker?.running_job_kind || null;
  const activeJobId = worker?.active_job_id ? String(worker.active_job_id) : null;
  const ourJobIds = new Set(
    (jobs || []).map((job) => String(job.id || "")).filter(Boolean),
  );
  const runningStore = (stores || []).find(
    (row) => String(row.status || "") === "running",
  ) || null;

  if (scan?.stop_requested_at) {
    const workerOffline = Boolean(worker) && !fresh;
    return {
      state: "stopping",
      tone: "warn",
      title: "Stopping…",
      text: workerOffline
        ? "Worker is offline. The scan will close when it is back or after the heartbeat expires."
        : "Finishing the current store. Products already read are kept.",
      store: runningStore?.domain || null,
    };
  }

  const waiting = waitingStoreOf(stores, now);
  if (waiting) {
    return {
      state: "waiting",
      tone: "warn",
      title: "Waiting for a rate-limit cooldown",
      text: `Resuming at ${formatClock(waiting.cooldown.retry_at, now)}. Offers read so far are kept.`,
      until: waiting.cooldown.retry_at,
      store: waiting.row?.domain || null,
    };
  }

  // An older heartbeat payload has no active id: a fresh product_intel
  // heartbeat then belongs to the live scan. With ids present, only an id that
  // is one of this scan's jobs counts as ours.
  const activeJobBelongsToUs = activeJobId === null
    || ourJobIds.size === 0
    || ourJobIds.has(activeJobId);
  const oursIsRunning = activeJobBelongsToUs
    && (Boolean(runningStore) || (kind === "product_intel" && ourJobIds.size === 0));

  if (fresh && kind === "product_intel" && oursIsRunning) {
    const progress = runningStore?.progress || null;
    const phase = progress?.phase || "reading_catalogue";
    const detail = phaseText(phase, progress, now);
    const where = runningStore?.domain ? ` ${runningStore.domain}` : "";
    return {
      state: "running",
      tone: "ok",
      title: `Running${where}`,
      text: detail || PHASE_LABELS[phase] || "The worker is reading the store.",
      store: runningStore?.domain || null,
      phase,
    };
  }

  if (wakeDidNotStart(wake)) {
    return {
      state: "not_started",
      tone: "warn",
      title: "Queued - worker not started",
      text: `${wake.message || "The worker did not start."} Nothing is lost: the scan stays queued until a worker starts.`,
    };
  }

  const differentJobIsRunning = Boolean(activeJobId)
    && ourJobIds.size > 0
    && !ourJobIds.has(activeJobId);
  if (fresh && differentJobIsRunning) {
    const label = KIND_LABELS[kind] || "worker";
    return {
      state: "queued_behind",
      tone: "info",
      title: "Queued behind another job",
      text: `The worker is running another ${label} job. This scan starts as soon as that job finishes.`,
    };
  }

  if (fresh || wake?.started || wake?.already_running) {
    return {
      state: "waking",
      tone: "info",
      title: "Waking the worker",
      text: fresh
        ? "The worker is online. Waiting for it to pick this scan up."
        : "The worker start was requested. Waiting for its heartbeat.",
    };
  }

  return {
    state: "queued",
    tone: "info",
    title: "Queued",
    text: "Waiting for a worker to pick the scan up.",
  };
}

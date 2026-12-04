/**
 * The Scan popup and banner models, kept pure so every state can be tested
 * without a browser, a database or a running worker.
 *
 * The rules here are the honest-count rules:
 *   * a store that read 796 of about 4,072 says exactly that, never "796
 *     products" and never "0 products";
 *   * expected totals come from the last Complete full scan;
 *   * a rate-limited store carries the worker's own retry_at, not a guess.
 */
import { formatNumber, plural } from "./format.js";
import { cooldownOfStore, formatClock, formatCountdown } from "./rateLimit.js";

export const PHASE_LABELS = {
  waking: "Waking the worker",
  reading_catalogue: "Reading catalogue",
  waiting_rate_limit: "Waiting out a rate limit",
  matching: "Matching products",
  saving: "Saving results",
  stopping: "Stopping…",
  done: "Done",
};

export function formatElapsed(seconds) {
  const value = Math.max(0, Number(seconds) || 0);
  const minutes = Math.floor(value / 60);
  return `${minutes}:${String(Math.floor(value % 60)).padStart(2, "0")}`;
}

/**
 * The read count for one store (or our catalogue).
 *
 * `latest` is the newest store-scan row; `lastComplete` is the newest Complete
 * full scan. A Complete row wins outright. Anything else is phrased as progress
 * against the last complete total, because a blocked 796-row read is not a
 * catalogue of 796 products.
 */
export function countLabel({ latest = null, lastComplete = null } = {}) {
  const status = String(latest?.status || "");
  const read = Number(latest?.records_read);
  const completeRead = Number(lastComplete?.records_read);
  const expected = Number(latest?.expected_records ?? completeRead);
  const hasRead = Number.isFinite(read) && read > 0;
  const hasCompleteRead = Number.isFinite(completeRead) && completeRead > 0;
  const hasExpected = Number.isFinite(expected) && expected > read;

  if (status === "complete" && Number.isFinite(read)) {
    return `${formatNumber(read)} products`;
  }
  if (!latest && hasCompleteRead) return `${formatNumber(completeRead)} products`;
  if (hasRead && hasExpected) {
    return `${formatNumber(read)} of about ${formatNumber(expected)} read`;
  }
  if (hasRead) return `${formatNumber(read)} read`;
  if (hasExpected) return `0 of about ${formatNumber(expected)} read`;
  if (Number.isFinite(read) && status === "complete") return "0 products";
  if (Number.isFinite(read)) return "0 read";
  return "no products yet";
}

/** The amber/red/neutral chip one store row shows. */
export function storeChip(store, now = Date.now()) {
  const cooldown = cooldownOfStore(store);
  if (cooldown && cooldown.until > now) {
    return {
      label: "Rate limited",
      tone: "rate",
      until: cooldown.retry_at,
      countdown: formatCountdown(cooldown.retry_at, now),
    };
  }
  const status = String(store?.status || "");
  if (status === "complete") return { label: "Done", tone: "green" };
  if (status === "running") return { label: "Running", tone: "amber" };
  if (status === "queued") return { label: "Queued", tone: "neutral" };
  if (status === "stopped" || (status === "partial" && String(store?.error_class || "") === "stopped")) {
    return { label: "Stopped", tone: "amber" };
  }
  if (status === "partial") return { label: "Partial", tone: "amber" };
  if (status === "blocked") return { label: "Blocked", tone: "red" };
  if (status === "failed") return { label: "Failed", tone: "red" };
  return { label: "Not checked", tone: "neutral" };
}

export function phaseText(phase, progress, now = Date.now()) {
  const pagesRead = Number(progress?.pages_read) || 0;
  const pagesExpected = Number(progress?.pages_expected) || 0;
  if (phase === "reading_catalogue") {
    if (pagesExpected > 0) {
      const page = Math.min(pagesRead + 1, pagesExpected);
      return `Reading catalogue · page ${page} of about ${pagesExpected}`;
    }
    return pagesRead > 0 ? `Reading catalogue · page ${pagesRead + 1}` : "Reading catalogue";
  }
  if (phase === "waiting_rate_limit") {
    const until = progress?.waiting_until;
    const remaining = until ? Date.parse(until) - now : NaN;
    if (Number.isFinite(remaining) && remaining > 0) {
      return `Waiting out a rate limit · resuming in ${formatCountdown(until, now)}`;
    }
    return "Resuming after the rate limit";
  }
  return PHASE_LABELS[phase] || PHASE_LABELS.waking;
}

/**
 * Everything the running card renders: the current store, one phase line, a
 * determinate or indeterminate bar, the elapsed timer and the per-store chips.
 */
export function progressViewModel(payload, now = Date.now()) {
  const scan = payload?.scan || null;
  const stores = payload?.stores || [];
  const worker = payload?.worker || null;
  const running = stores.find((row) => String(row.status) === "running") || null;
  const queued = stores.find((row) => String(row.status) === "queued") || null;
  const waiting =
    stores.find((row) => {
      const cooldown = cooldownOfStore(row);
      return cooldown && cooldown.until > now;
    }) || null;
  const active = running || queued || null;
  const stopping = Boolean(scan?.stop_requested_at)
    && (Boolean(active) || ["queued", "running"].includes(String(scan?.status || "")));
  const workerOffline = Boolean(worker) && worker.heartbeat_fresh !== true;
  const progress = active?.progress || null;
  const phase = stopping
    ? "stopping"
    : waiting
      ? "waiting_rate_limit"
      : progress?.phase || (running ? "reading_catalogue" : queued ? "waking" : "done");
  const waitProgress = waiting
    ? {
        ...(waiting.progress || {}),
        waiting_until: waiting.rate_limited_until || waiting.progress?.waiting_until || null,
      }
    : progress;
  const pagesRead = Number(progress?.pages_read) || 0;
  const pagesExpected = Number(progress?.pages_expected) || 0;
  const determinate = phase === "reading_catalogue" && pagesExpected > 0;
  const percent = determinate
    ? Math.min(100, Math.max(0, Math.round((pagesRead * 100) / pagesExpected)))
    : 0;
  const startedAt = scan?.started_at || running?.started_at || null;
  const elapsedSec = startedAt
    ? Math.max(0, Math.floor((now - Date.parse(startedAt)) / 1000))
    : null;
  const chips = stores.map((store) => {
    const baseChip = storeChip(store, now);
    const chip = stopping && String(store?.status || "") === "running"
      ? { ...baseChip, label: "Stopping…" }
      : baseChip;
    return {
      store_id: String(store.store_id || store.id || ""),
      domain: store.domain || "",
      ...chip,
    };
  });
  const finished = stores.filter(
    (store) => !["queued", "running"].includes(String(store?.status || "")),
  ).length;
  const text = stopping
    ? (workerOffline
        ? "Worker is offline. The scan will close when it is back or after the heartbeat expires."
        : "Finishing the current store. Products already read are kept.")
    : phaseText(phase, waiting ? waitProgress : progress, now);

  return {
    store: active?.domain || null,
    phase,
    stopping,
    workerOffline,
    text,
    waitingUntil: waiting?.rate_limited_until || null,
    determinate,
    percent,
    elapsedSec,
    chips,
    finished,
    total: stores.length,
    summary: `${finished} of ${stores.length} stores finished`,
    isWaiting: phase === "waiting_rate_limit",
  };
}

function storeReads(store) {
  const read = Number(store?.records_read);
  return Number.isFinite(read) && read > 0 ? read : 0;
}

function expectedFor(store) {
  const expected = Number(
    store?.last_complete_records
      ?? store?.progress?.records_expected
      ?? store?.records_expected,
  );
  return Number.isFinite(expected) && expected > 0 ? expected : null;
}

/**
 * The result banner after a scan ends.
 *
 * One store is named when it is the only problem, so the copy can say
 * "libertystore.lk is rate limiting us" instead of a generic all-stores line.
 * Grammatically correct singular/plural comes from `plural()`.
 */
function isStoppedStore(row) {
  return String(row?.status || "") === "stopped" || String(row?.error_class || "") === "stopped";
}

export function scanResultBanner(scan, stores = [], now = Date.now()) {
  const rows = stores || [];
  const total = rows.length;
  if (!total) return null;
  const complete = rows.filter((row) => String(row.status) === "complete").length;
  const failed = rows.filter(
    (row) => ["failed", "blocked"].includes(String(row.status || "")) && !isStoppedStore(row),
  );
  const stopped = String(scan?.status || "") === "stopped"
    || Boolean(scan?.stop_requested_at)
    || rows.some(isStoppedStore);
  const rateLimited = failed.filter((row) => {
    const cooldown = cooldownOfStore(row);
    return (
      String(row.error_class || "") === "http_429"
      || Boolean(row.rate_limited_until)
      || Boolean(cooldown)
    );
  });

  if (rateLimited.length === 1 && failed.length === 1 && total === 1) {
    const row = rateLimited[0];
    const read = storeReads(row);
    const expected = expectedFor(row);
    const retryAfter = Number(row.rate_limit?.retry_after_sec);
    const cooldown = cooldownOfStore(row);
    const until = cooldown?.retry_at || row.rate_limited_until || null;
    const readText = expected
      ? `Read ${formatNumber(read)} of about ${formatNumber(expected)} products.`
      : `Read ${formatNumber(read)} products.`;
    const waitText = Number.isFinite(retryAfter) && retryAfter > 0
      ? `The store asked us to wait ${Math.round(retryAfter)} seconds.`
      : "The store asked us to slow down.";
    return {
      tone: "rate",
      title: `${row.domain || "The store"} is rate limiting us`,
      detail: `${readText} ${waitText}`,
      retryAt: until,
      retryLabel: until ? `Retry at ${formatClock(until, now)}` : "Retry",
      technical: row.errors?.[0]?.message || null,
      storeIds: [String(row.store_id || "")].filter(Boolean),
    };
  }

  const failedTitle = failed.length === total
    ? `${plural(failed.length, "store")} couldn't be scanned`
    : `${failed.length} of ${total} stores couldn't be scanned`;

  if (failed.length) {
    const limited = rateLimited.length
      ? ` ${rateLimited.length === 1 ? "One store is" : `${rateLimited.length} stores are`} rate limiting us.`
      : "";
    return {
      tone: rateLimited.length ? "rate" : "failed",
      title: failedTitle,
      detail: `${plural(complete, "store")} completed.${limited}`,
      retryAt: null,
      retryLabel: "Retry",
      technical: failed[0]?.errors?.[0]?.message || null,
      storeIds: failed.map((row) => String(row.store_id || "")).filter(Boolean),
    };
  }

  if (complete === total) {
    return {
      tone: "success",
      title: total === 1 ? "The store was scanned" : "All stores were scanned",
      detail: `${plural(total, "store")} completed in this scan.`,
      retryAt: null,
      retryLabel: null,
      technical: null,
      storeIds: [],
    };
  }

  if (stopped) {
    const detail = complete > 0
      ? `${plural(complete, "store")} completed before the scan stopped. Products already read are kept.`
      : "Stopped by user. Products already read are kept.";
    return {
      tone: "partial",
      title: "Scan stopped",
      detail,
      retryAt: null,
      retryLabel: null,
      technical: null,
      storeIds: [],
    };
  }

  return {
    tone: "partial",
    title: "The scan finished with gaps",
    detail: `${plural(complete, "store")} completed of ${total}.`,
    retryAt: null,
    retryLabel: "Retry partial",
    technical: null,
    storeIds: [],
  };
}

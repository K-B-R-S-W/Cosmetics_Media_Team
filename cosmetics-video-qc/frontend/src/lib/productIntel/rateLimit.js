/**
 * Rate-limit facts that the worker already writes into the job details JSONB.
 *
 * No new table and no new column: `product_intel_scan_jobs.details` carries
 * `rate_limit` (host, retry_after_sec, retry_at, request_ordinal,
 * host_elapsed_sec, pages_read) and `progress` (phase, page counters, ...).
 * This module is the one place that reads those two objects, so the stores
 * route, the scans route, the popup and the banner cannot disagree.
 */

function objectOf(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

export function jobDetailsOf(job) {
  return objectOf(job?.details);
}

export function progressOfJob(job) {
  const progress = objectOf(jobDetailsOf(job).progress);
  return Object.keys(progress).length ? progress : null;
}

export function rateLimitOfJob(job) {
  const details = jobDetailsOf(job);
  const raw = objectOf(details.rate_limit);
  const retryAtRaw = raw.retry_at || details.retry_at || null;
  const untilMs = retryAtRaw ? Date.parse(retryAtRaw) : NaN;
  if (!Number.isFinite(untilMs)) return null;
  const retryAfter = Number(raw.retry_after_sec ?? details.retry_after_sec);
  return {
    ...raw,
    retry_at: new Date(untilMs).toISOString(),
    until_ms: untilMs,
    retry_after_sec: Number.isFinite(retryAfter) ? retryAfter : null,
    request_ordinal: Number.isFinite(Number(raw.request_ordinal))
      ? Number(raw.request_ordinal)
      : null,
    host_elapsed_sec: Number.isFinite(Number(raw.host_elapsed_sec))
      ? Number(raw.host_elapsed_sec)
      : null,
    pages_read: Number.isFinite(Number(raw.pages_read)) ? Number(raw.pages_read) : null,
    host: raw.host || null,
  };
}

/** The newest job for each store (a scan has at most one job per store). */
export function latestJobByStore(jobs = []) {
  const byStore = new Map();
  for (const job of jobs || []) {
    const id = String(job?.store_id || "");
    if (!id) continue;
    const current = byStore.get(id);
    const stamp = String(job.updated_at || job.finished_at || job.started_at || job.created_at || "");
    const currentStamp = current
      ? String(current.updated_at || current.finished_at || current.started_at || current.created_at || "")
      : "";
    if (!current || stamp >= currentStamp) byStore.set(id, job);
  }
  return byStore;
}

/**
 * The rate-limit cooldown per store, only while it has not elapsed.
 *
 * A store can have an older blocked job and a newer successful one; the newest
 * job wins. Once `retry_at` is in the past the entry is dropped, so "Scan all"
 * never skips a store whose cooldown is over.
 */
export function rateLimitsByStore(jobs = [], now = Date.now()) {
  const out = {};
  for (const [storeId, job] of latestJobByStore(jobs)) {
    const info = rateLimitOfJob(job);
    if (!info || info.until_ms <= now) continue;
    out[storeId] = {
      ...info,
      job_id: job.id || null,
      scan_id: job.scan_id || null,
      job_status: job.status || null,
    };
  }
  return out;
}

/** The cooldown on a store row produced by buildStoresView. */
export function cooldownOfStore(store) {
  const until = Date.parse(store?.rate_limited_until || "");
  if (!Number.isFinite(until)) return null;
  return {
    until,
    retry_at: new Date(until).toISOString(),
    retry_after_sec: Number(store?.rate_limit?.retry_after_sec) || null,
    host: store?.rate_limit?.host || null,
  };
}

/**
 * The resume cursor a blocked store carries, or null.
 *
 * A blocked scan stops on a page it never read; the worker remembers that page
 * so the next scan starts there instead of paying for pages 1..N-1 again. The
 * row is only meaningful while the cursor is still fresh, so an expired one is
 * reported as absent rather than as a promise the next scan cannot keep.
 */
export function checkpointOfStore(store, now = Date.now()) {
  const raw = store?.feed_checkpoint || store?.checkpoint || null;
  if (!raw) return null;
  const nextPage = Number(raw.next_page);
  if (!Number.isFinite(nextPage) || nextPage < 1) return null;
  const updatedMs = Date.parse(raw.updated_at || "");
  const maxAgeMs = Number(raw.max_age_hours) * 3600 * 1000;
  if (Number.isFinite(updatedMs) && Number.isFinite(maxAgeMs) && maxAgeMs > 0) {
    if (now - updatedMs > maxAgeMs) return null;
  }
  const pagesSaved = Number(raw.pages_read_total);
  const pagesTotal = Number(
    store?.last_complete?.pages_read ?? store?.progress?.pages_expected,
  );
  return {
    next_page: Math.floor(nextPage),
    pages_read_total: Number.isFinite(pagesSaved) ? Math.floor(pagesSaved) : 0,
    pages_total: Number.isFinite(pagesTotal) && pagesTotal > 0 ? Math.floor(pagesTotal) : null,
    updated_at: raw.updated_at || null,
    feed_pass: raw.feed_pass || null,
    page_size: Number.isFinite(Number(raw.page_size)) ? Number(raw.page_size) : null,
  };
}

/**
 * "Resumes from page 4 · 3 pages saved" for a blocked row with a live cursor.
 *
 * Returns null when there is no cursor or the store is not resumable, so the
 * caller renders nothing rather than an empty promise.
 */
export function resumeLabel(store, now = Date.now()) {
  const status = String(store?.status || "");
  if (status && !["blocked", "partial"].includes(status)) return null;
  const checkpoint = checkpointOfStore(store, now);
  if (!checkpoint) return null;
  const pages = checkpoint.pages_read_total;
  return `Resumes from page ${checkpoint.next_page} · ${pages} ${pages === 1 ? "page" : "pages"} saved`;
}

/**
 * Pages still to read on a resume. Estimates must count the remaining pages,
 * never the whole catalogue, or a resumed store looks as expensive as a fresh one.
 */
export function remainingPages(store, now = Date.now()) {
  const checkpoint = checkpointOfStore(store, now);
  if (!checkpoint) return null;
  const total = checkpoint.pages_total;
  if (!total) return null;
  return Math.max(0, total - (checkpoint.next_page - 1));
}

export function cooldownRemainingSec(store, now = Date.now()) {
  const cooldown = cooldownOfStore(store);
  if (!cooldown) return 0;
  return Math.max(0, Math.ceil((cooldown.until - now) / 1000));
}

export function formatClock(iso) {
  const value = typeof iso === "number" ? iso : Date.parse(iso || "");
  if (!Number.isFinite(value)) return "";
  const options = {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    // The app shows Sri Lanka times everywhere else; the cooldown is a wall
    // clock the owner reads, so keep one timezone for every surface.
    timeZone: "Asia/Colombo",
  };
  return new Intl.DateTimeFormat("en-US", options).format(new Date(value));
}

/** "0:42" or "1:05" for a cooldown that is still running. */
export function formatCountdown(iso, now = Date.now()) {
  const until = typeof iso === "number" ? iso : Date.parse(iso || "");
  if (!Number.isFinite(until)) return "";
  const remaining = Math.max(0, Math.ceil((until - now) / 1000));
  const minutes = Math.floor(remaining / 60);
  const seconds = remaining % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/**
 * Split a requested store set into the ones that may start and the ones still
 * inside a cooldown. A caller that skips a store must be able to say which one
 * and until when, never a bare "some were skipped".
 */
export function splitCoolingStores(stores = [], storeIds = [], now = Date.now()) {
  const byId = new Map((stores || []).map((store) => [String(store.id), store]));
  const ready = [];
  const skipped = [];
  for (const id of [...new Set((storeIds || []).map(String))]) {
    const store = byId.get(id);
    const cooldown = cooldownOfStore(store);
    if (cooldown && cooldown.until > now) {
      skipped.push({
        store_id: id,
        domain: store.domain || id,
        until: cooldown.retry_at,
        until_ms: cooldown.until,
      });
    } else {
      ready.push(id);
    }
  }
  return { ready, skipped };
}

/** The one line a skipped-cooldown notice shows. */
export function cooldownSkipMessage(skipped = [], now = Date.now()) {
  if (!skipped.length) return null;
  const names = skipped.map((row) => row.domain).join(", ");
  const latest = skipped.reduce(
    (max, row) => (row.until_ms > max ? row.until_ms : max),
    0,
  );
  return `Skipped ${names} until ${formatClock(latest, now)} — the store asked us to wait.`;
}

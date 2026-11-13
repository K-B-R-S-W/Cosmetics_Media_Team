/**
 * Durable per-queued-row limit for repeated Fly wake calls.
 *
 * A worker that dies before it claims a queued row leaves that row in
 * `queued`. The status routes re-check the stale queue, so without a limit a
 * crash-loop would start (and bill) the Machine forever. There is no queue
 * column for wake attempts and this change adds no migration, so attempts are
 * stored as small `settings` rows, one row per attempt:
 *
 *   __system_wake_attempt:<source>:<id>:<n>
 *
 * The `settings.key` primary key makes each attempt slot unique, so two
 * concurrent pollers cannot both spend the same attempt. The stored `at`
 * timestamp keeps the existing 30-second spacing between starts.
 */
export const WAKE_ATTEMPT_PREFIX = "__system_wake_attempt:";
export const WAKE_ATTEMPT_LIMIT = 3;
export const WAKE_ATTEMPT_SPACING_MS = 30_000;
export const WAKE_ATTEMPT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
export const WAKE_LIMIT_MESSAGE =
  "The worker did not start after 3 attempts. Check the Fly machine, then re-queue the work.";

// The stale sweep is one bounded delete (prefix + age). Per process it runs at
// most hourly even when a running job is polled every few seconds.
const WAKE_ATTEMPT_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

function cleanupResult(error) {
  if (!error) return { ok: true };
  return { ok: false, error: error?.message || String(error) };
}

export function wakeAttemptPrefix(source, id) {
  return `${WAKE_ATTEMPT_PREFIX}${source}:${id}:`;
}

export function wakeAttemptKey(source, id, attempt) {
  return `${wakeAttemptPrefix(source, id)}${attempt}`;
}

export function attemptNumberFromKey(key) {
  const match = String(key || "").match(/:(\d+)$/);
  return match ? Number(match[1]) : NaN;
}

export function parseWakeAttemptKey(key) {
  const raw = String(key || "");
  if (!raw.startsWith(WAKE_ATTEMPT_PREFIX)) return null;
  const rest = raw.slice(WAKE_ATTEMPT_PREFIX.length);
  const parts = rest.split(":");
  if (parts.length !== 3) return null;
  const [source, id, attemptText] = parts;
  const attempt = Number(attemptText);
  if (!source || !id || !Number.isInteger(attempt) || attempt < 1) return null;
  return { source, id, attempt };
}

function result(allowed, attempts, reason) {
  return { allowed, attempts, reason };
}

function decideFromRows(rows, { now, limit, spacingMs }) {
  const attempts = rows.length;
  if (attempts >= limit) return result(false, attempts, "limit");
  const last = rows[rows.length - 1];
  const lastAt = Date.parse(last?.value?.at || last?.at || "");
  if (Number.isFinite(lastAt) && now - lastAt < spacingMs) {
    return result(false, attempts, "spacing");
  }
  return result(true, attempts + 1, "claimed");
}

/** In-process store for tests and for callers that do not supply a database. */
export function createMemoryWakeAttemptStore() {
  const rows = new Map();
  const cleanedRows = new Set();
  let lastSweepAt = 0;

  function rowsFor(source, id) {
    return [...rows.entries()]
      .filter(([key]) => key.startsWith(wakeAttemptPrefix(source, id)))
      .sort((a, b) => attemptNumberFromKey(a[0]) - attemptNumberFromKey(b[0]))
      .map(([key, value]) => ({ key, value }));
  }

  return {
    async claim({ source, id, now = Date.now(), limit = WAKE_ATTEMPT_LIMIT, spacingMs = WAKE_ATTEMPT_SPACING_MS }) {
      const existing = rowsFor(source, id);
      const decision = decideFromRows(existing, { now, limit, spacingMs });
      if (!decision.allowed) return decision;
      const key = wakeAttemptKey(source, id, decision.attempts);
      rows.set(key, { source, id, attempt: decision.attempts, at: new Date(now).toISOString() });
      cleanedRows.delete(wakeAttemptPrefix(source, id));
      return decision;
    },
    async count({ source, id }) {
      return rowsFor(source, id).length;
    },
    async cleanup({
      source,
      id,
      now = Date.now(),
      deleteCurrentRow = true,
      maxAgeMs = WAKE_ATTEMPT_MAX_AGE_MS,
    }) {
      if (deleteCurrentRow && source && id) {
        const prefix = wakeAttemptPrefix(source, id);
        if (!cleanedRows.has(prefix)) {
          for (const key of [...rows.keys()]) {
            if (key.startsWith(prefix)) rows.delete(key);
          }
          cleanedRows.add(prefix);
        }
      }
      if (lastSweepAt === 0 || now < lastSweepAt || now - lastSweepAt >= WAKE_ATTEMPT_SWEEP_INTERVAL_MS) {
        lastSweepAt = now;
        const cutoff = now - maxAgeMs;
        for (const [key, value] of [...rows.entries()]) {
          const at = Date.parse(value?.at || "");
          if (Number.isFinite(at) && at < cutoff) rows.delete(key);
        }
      }
      return cleanupResult(null);
    },
  };
}

/** Supabase-backed store. `settings` already exists, so no migration is needed. */
export function createSupabaseWakeAttemptStore(supabase) {
  const cleanedRows = new Set();
  let lastSweepAt = 0;

  async function read(source, id) {
    const { data, error } = await supabase
      .from("settings")
      .select("key, value")
      .like("key", `${wakeAttemptPrefix(source, id)}%`);
    if (error) throw error;
    return (data || []).sort((a, b) => attemptNumberFromKey(a.key) - attemptNumberFromKey(b.key));
  }

  return {
    async claim({ source, id, now = Date.now(), limit = WAKE_ATTEMPT_LIMIT, spacingMs = WAKE_ATTEMPT_SPACING_MS }) {
      const existing = await read(source, id);
      const decision = decideFromRows(existing, { now, limit, spacingMs });
      if (!decision.allowed) return decision;
      const { error } = await supabase.from("settings").insert({
        key: wakeAttemptKey(source, id, decision.attempts),
        value: {
          source,
          id,
          attempt: decision.attempts,
          at: new Date(now).toISOString(),
        },
      });
      if (error) {
        // Another poller won this slot. Do not spend the next slot in the same
        // instant; the 30-second spacing belongs to the winning wake.
        if (error.code === "23505") return result(false, decision.attempts, "concurrent");
        throw error;
      }
      cleanedRows.delete(wakeAttemptPrefix(source, id));
      return decision;
    },
    async count({ source, id }) {
      return (await read(source, id)).length;
    },
    async cleanup({
      source,
      id,
      now = Date.now(),
      deleteCurrentRow = true,
      maxAgeMs = WAKE_ATTEMPT_MAX_AGE_MS,
    }) {
      let failure = null;

      if (deleteCurrentRow && source && id) {
        const prefix = wakeAttemptPrefix(source, id);
        if (!cleanedRows.has(prefix)) {
          try {
            const { error } = await supabase
              .from("settings")
              .delete()
              .like("key", `${prefix}%`);
            if (error) {
              failure = error;
            } else {
              cleanedRows.add(prefix);
            }
          } catch (error) {
            failure = error;
          }
        }
      }

      if (lastSweepAt === 0 || now < lastSweepAt || now - lastSweepAt >= WAKE_ATTEMPT_SWEEP_INTERVAL_MS) {
        lastSweepAt = now;
        const cutoff = new Date(now - maxAgeMs).toISOString();
        try {
          // One bounded delete: only the wake-attempt prefix AND only rows
          // older than the cutoff. No other settings key can match.
          const { error } = await supabase
            .from("settings")
            .delete()
            .like("key", `${WAKE_ATTEMPT_PREFIX}%`)
            .lt("updated_at", cutoff);
          if (error && !failure) failure = error;
        } catch (error) {
          if (!failure) failure = error;
        }
      }

      return cleanupResult(failure);
    },
  };
}

/**
 * True when a row that is still queued has spent all its wake attempts.
 * `queuedJobIds` and `queuedRunIds` are the rows the health route actually
 * sees as queued, so attempts recorded for finished rows do not turn the
 * sidebar red again.
 */
export function wakeLimitReached({
  attemptKeys = [],
  queuedJobIds = [],
  queuedRunIds = [],
  limit = WAKE_ATTEMPT_LIMIT,
}) {
  const jobs = new Set(queuedJobIds.map(String));
  const runs = new Set(queuedRunIds.map(String));
  const counts = new Map();
  for (const key of attemptKeys) {
    const parsed = parseWakeAttemptKey(key);
    if (!parsed) continue;
    counts.set(`${parsed.source}:${parsed.id}`, (counts.get(`${parsed.source}:${parsed.id}`) || 0) + 1);
  }
  for (const [rowKey, count] of counts) {
    if (count < limit) continue;
    const separator = rowKey.indexOf(":");
    const source = rowKey.slice(0, separator);
    const id = rowKey.slice(separator + 1);
    if (source === "analyze-stale" && jobs.has(id)) return true;
    if (source === "competitors-stale" && runs.has(id)) return true;
  }
  return false;
}

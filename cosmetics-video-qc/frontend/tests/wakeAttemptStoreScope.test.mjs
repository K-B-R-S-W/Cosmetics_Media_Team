import test from "node:test";
import assert from "node:assert/strict";

import {
  WAKE_ATTEMPT_PREFIX,
  createSupabaseWakeAttemptStore,
} from "../src/lib/wakeAttemptStore.js";

const NOW = Date.parse("2026-11-13T06:00:00Z");

/**
 * A counting PostgREST stand-in. `selectKeys` are the rows a read returns;
 * deletes and inserts are recorded so a test can count real SQL verbs.
 */
function countingSupabase(selectKeys = []) {
  const deletes = [];
  const inserts = [];

  function selectBuilder() {
    const record = { filters: [] };
    const api = {
      like(column, value) {
        record.filters.push(["like", column, value]);
        return api;
      },
      then(resolve) {
        resolve({
          data: selectKeys.map((key) => ({
            key,
            value: { attempt: Number(String(key).match(/:(\d+)$/)?.[1] || 0) },
          })),
          error: null,
        });
      },
    };
    return api;
  }

  function deleteBuilder() {
    const record = { filters: [] };
    deletes.push(record);
    const api = {
      like(column, value) {
        record.filters.push(["like", column, value]);
        return api;
      },
      lt(column, value) {
        record.filters.push(["lt", column, value]);
        return api;
      },
      then(resolve) {
        resolve({ error: null });
      },
    };
    return api;
  }

  return {
    deletes,
    inserts,
    supabase: {
      from(table) {
        assert.equal(table, "settings");
        return {
          select: () => selectBuilder(),
          insert: (value) => {
            inserts.push(value);
            return Promise.resolve({ error: null });
          },
          delete: () => deleteBuilder(),
        };
      },
    },
  };
}

function isSweep(record) {
  return record.filters.some(([op, column, value]) =>
    op === "like" && column === "key"
    && String(value).startsWith(`${WAKE_ATTEMPT_PREFIX.replace(/_/g, "\\_")}%`));
}

test("the Supabase cleanup throttle survives per-request store construction", async () => {
  const fake = countingSupabase();

  // Each iteration is a fresh API request building its own store instance.
  for (let index = 0; index < 3; index += 1) {
    const store = createSupabaseWakeAttemptStore(fake.supabase);
    const result = await store.cleanup({
      source: "analyze-stale",
      id: `job-${index}`,
      now: NOW + index * 1_000,
    });
    assert.equal(result.ok, true);
  }

  const rowDeletes = fake.deletes.filter((record) => !isSweep(record));
  const sweeps = fake.deletes.filter(isSweep);
  assert.equal(fake.deletes.length, 4, "three row deletes plus one sweep");
  assert.equal(rowDeletes.length, 3, "one row-delete per cleaned row");
  assert.equal(sweeps.length, 1, "at most one stale sweep per hour per process");
});

test("a per-request store still cleans the same row only once", async () => {
  const fake = countingSupabase();

  for (let index = 0; index < 3; index += 1) {
    const store = createSupabaseWakeAttemptStore(fake.supabase);
    await store.cleanup({ source: "competitors-stale", id: "run-1", now: NOW + index });
  }

  const rowDeletes = fake.deletes.filter((record) => !isSweep(record));
  assert.equal(rowDeletes.length, 1, "the exact-prefix guard is process-wide too");
});

test("claim uses max(existing attempt)+1, not count+1, when a slot is missing", async () => {
  const prefix = `${WAKE_ATTEMPT_PREFIX}analyze-stale:job-1:`;
  const fake = countingSupabase([`${prefix}1`, `${prefix}3`]);

  const store = createSupabaseWakeAttemptStore(fake.supabase);
  const decision = await store.claim({ source: "analyze-stale", id: "job-1", now: NOW });

  assert.equal(decision.allowed, true);
  assert.equal(decision.attempts, 4);
  assert.equal(fake.inserts.length, 1);
  assert.equal(fake.inserts[0].key, `${prefix}4`);
});

test("LIKE prefixes escape underscores so no other settings key can match", async () => {
  const fake = countingSupabase();
  const store = createSupabaseWakeAttemptStore(fake.supabase);
  await store.cleanup({ source: "analyze-stale", id: "job-1", now: NOW });

  const escapedPrefix = WAKE_ATTEMPT_PREFIX.replace(/_/g, "\\_");
  const patterns = fake.deletes.flatMap((record) =>
    record.filters.filter(([op]) => op === "like").map(([, , value]) => value));
  assert.ok(patterns.length >= 1);
  for (const pattern of patterns) {
    assert.match(pattern, /\\_\\_system\\_wake\\_attempt:/);
    assert.ok(pattern.startsWith(escapedPrefix), pattern);
  }
});

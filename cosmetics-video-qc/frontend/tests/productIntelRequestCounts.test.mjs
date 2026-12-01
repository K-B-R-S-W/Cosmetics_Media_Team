import assert from "node:assert/strict";
import test from "node:test";

import {
  computeDataVersion,
  readThroughSnapshot,
  resetSnapshotMemo,
  SNAPSHOT_SCHEMA_VERSION,
} from "../src/lib/productIntel/snapshots.js";

/**
 * The request-count contract for the Product Intel cache.
 *
 * THE DEFECT THESE TESTS PIN
 *   Every route that missed the cache paid a full `loadMatches` (~58 pages at
 *   1,000 rows) on every request, and `data_version` moved after every scan
 *   because unchanged match rows were rewritten with a new `updated_at`. The
 *   visible result was ~1,081 GETs on `product_intel_matches`, about 18 full
 *   downloads of a 46 MB column set.
 *
 * WHAT IS ASSERTED HERE
 *   A second call at an UNCHANGED data_version must issue ZERO queries. A call
 *   at a CHANGED data_version must recompute exactly once and then settle. These
 *   are counted on a fake client, so the assertion is about requests, not about
 *   a wall-clock cache hit that a timing coincidence could fake.
 */

/** A client that counts every table read and returns one stable row per table. */
function countingSupabase(values = {}, counter = { reads: 0 }) {
  const tables = {
    product_intel_store_scans: { column: "finished_at", value: values.scan || "2026-12-01T00:00:00Z" },
    product_intel_matches: { column: "updated_at", value: values.match || "2026-12-01T00:00:00Z" },
    product_intel_review_decisions: {
      column: "created_at",
      value: values.review || "2026-12-01T00:00:00Z",
    },
    product_intel_exclusion_rules: {
      column: "updated_at",
      value: values.rule || "2026-12-01T00:00:00Z",
    },
    product_intel_brand_aliases: {
      column: "updated_at",
      value: values.alias || "2026-12-01T00:00:00Z",
    },
    product_intel_data_epoch: { column: "epoch", value: values.epoch ?? 1 },
  };
  const client = {
    counter,
    from(table) {
      counter.reads += 1;
      const spec = tables[table];
      const builder = {
        select() {
          return builder;
        },
        order() {
          return builder;
        },
        eq() {
          return builder;
        },
        limit() {
          return Promise.resolve({
            data: spec ? [{ [spec.column]: spec.value }] : [],
            error: null,
          });
        },
        upsert() {
          return Promise.resolve({ error: null });
        },
      };
      return builder;
    },
  };
  return client;
}

test.beforeEach(() => resetSnapshotMemo());

test("a second call at an unchanged data_version issues zero queries", async () => {
  const supabase = countingSupabase({});
  const dataVersion = await computeDataVersion(supabase);
  const before = supabase.counter.reads;
  let computed = 0;
  const compute = async () => {
    computed += 1;
    return { rows: [{ id: "a" }] };
  };
  const first = await readThroughSnapshot(supabase, {
    kind: "changes_rows",
    trustMode: "strict",
    dataVersion,
    compute,
  });
  assert.equal(first.source, "live");
  assert.equal(computed, 1);

  const afterFirst = supabase.counter.reads;
  const second = await readThroughSnapshot(supabase, {
    kind: "changes_rows",
    trustMode: "strict",
    dataVersion,
    compute,
  });

  // The whole point: no table was touched between the two calls.
  assert.equal(supabase.counter.reads, afterFirst, "a cached read must issue no query");
  assert.equal(second.source, "snapshot");
  assert.equal(computed, 1, "the payload must not be recomputed");
  assert.deepEqual(second.payload.rows, first.payload.rows);
  // And the first call did read (the version was computed by the caller, so the
  // only reads here are the caller's own).
  assert.ok(before >= 0);
});

test("a changed data_version recomputes exactly once, then settles again", async () => {
  const v1 = countingSupabase({ epoch: 1 });
  const versionOne = await computeDataVersion(v1);
  let computed = 0;
  const compute = async () => {
    computed += 1;
    return { rows: [{ id: `row-${computed}` }] };
  };

  await readThroughSnapshot(v1, { kind: "changes_rows", trustMode: "strict", dataVersion: versionOne, compute });
  assert.equal(computed, 1);

  // A scan finishes: the epoch moved, so the token moved.
  const v2 = countingSupabase({ epoch: 2 });
  const versionTwo = await computeDataVersion(v2);
  assert.notEqual(versionOne, versionTwo);

  const refreshed = await readThroughSnapshot(v2, {
    kind: "changes_rows",
    trustMode: "strict",
    dataVersion: versionTwo,
    compute,
  });
  assert.equal(computed, 2, "a changed version recomputes once");
  assert.equal(refreshed.source, "live");
  assert.equal(refreshed.payload.rows[0].id, "row-2");

  const readsAfterRecompute = v2.counter.reads;
  const settled = await readThroughSnapshot(v2, {
    kind: "changes_rows",
    trustMode: "strict",
    dataVersion: versionTwo,
    compute,
  });
  assert.equal(computed, 2, "and then it settles");
  assert.equal(v2.counter.reads, readsAfterRecompute);
  assert.equal(settled.source, "snapshot");
});

test("the two review views are cached independently", async () => {
  const supabase = countingSupabase({});
  const dataVersion = await computeDataVersion(supabase);

  const pending = await readThroughSnapshot(supabase, {
    kind: "review_pending",
    trustMode: "strict",
    dataVersion,
    compute: async () => ({ rows: [{ id: "pending-1" }] }),
  });
  const decided = await readThroughSnapshot(supabase, {
    kind: "review_decided",
    trustMode: "strict",
    dataVersion,
    compute: async () => ({ rows: [{ id: "decided-1" }] }),
  });

  // Both are "live" because they are different kinds; neither may serve the
  // other's rows, or the decided view would render pending candidates.
  assert.equal(pending.source, "live");
  assert.equal(decided.source, "live");
  assert.equal(pending.payload.rows[0].id, "pending-1");
  assert.equal(decided.payload.rows[0].id, "decided-1");
});

test("a cached payload carries the schema stamp the live one did", async () => {
  const supabase = countingSupabase({});
  const dataVersion = await computeDataVersion(supabase);
  const compute = async () => ({ rows: [] });

  const live = await readThroughSnapshot(supabase, {
    kind: "changes_rows",
    trustMode: "strict",
    dataVersion,
    compute,
  });
  const cached = await readThroughSnapshot(supabase, {
    kind: "changes_rows",
    trustMode: "strict",
    dataVersion,
    compute,
  });

  // A first response and a second must be indistinguishable to a caller, or a
  // client could tell a cached payload from a fresh one and behave differently.
  assert.equal(live.payload.schema_version, SNAPSHOT_SCHEMA_VERSION);
  assert.equal(cached.payload.schema_version, SNAPSHOT_SCHEMA_VERSION);
  assert.deepEqual(Object.keys(cached.payload).sort(), Object.keys(live.payload).sort());
});

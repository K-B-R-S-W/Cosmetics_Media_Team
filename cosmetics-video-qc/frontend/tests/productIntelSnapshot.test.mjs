import test from "node:test";
import assert from "node:assert/strict";

import { computeDataVersion } from "../src/lib/productIntel/snapshots.js";

/**
 * A fake Supabase that returns one row per table, so a change to any single
 * input must change the hash.
 */
function fakeSupabase(values = {}) {
  const tables = {
    product_intel_store_scans: { column: "finished_at", value: values.scan || "2026-11-26T00:00:00Z" },
    product_intel_matches: { column: "updated_at", value: values.match || "2026-11-26T00:00:00Z" },
    product_intel_review_decisions: {
      column: "created_at",
      value: values.review || "2026-11-26T00:00:00Z",
    },
    product_intel_exclusion_rules: {
      column: "updated_at",
      value: values.rule || "2026-11-26T00:00:00Z",
    },
    product_intel_brand_aliases: {
      column: "updated_at",
      value: values.alias || "2026-11-26T00:00:00Z",
    },
    product_intel_data_epoch: {
      column: "epoch",
      value: values.epoch ?? 1,
    },
  };
  return {
    from(table) {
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
      };
      return builder;
    },
  };
}

test("the same inputs give the same version", async () => {
  const a = await computeDataVersion(fakeSupabase());
  const b = await computeDataVersion(fakeSupabase());
  assert.equal(a, b);
});

const inputs = ["scan", "match", "review", "rule", "alias"];

for (const input of inputs) {
  test(`changing the ${input} input changes the version`, async () => {
    const base = await computeDataVersion(fakeSupabase());
    const changed = await computeDataVersion(
      fakeSupabase({ [input]: "2026-11-26T01:00:00Z" }),
    );
    assert.notEqual(base, changed, input);
  });
}

test("bumping the epoch alone changes the version, with no timestamp change", async () => {
  const base = await computeDataVersion(fakeSupabase());
  const bumped = await computeDataVersion(fakeSupabase({ epoch: 2 }));
  assert.notEqual(base, bumped);
});

test("a delete followed by an epoch bump is visible even though timestamps are unchanged", async () => {
  // A delete leaves every MAX(timestamp) untouched; the epoch is the only signal.
  const before = await computeDataVersion(fakeSupabase({ epoch: 7 }));
  const afterDelete = await computeDataVersion(fakeSupabase({ epoch: 7 }));
  const afterBump = await computeDataVersion(fakeSupabase({ epoch: 8 }));
  assert.equal(before, afterDelete);
  assert.notEqual(before, afterBump);
});

test("moving a timestamp backwards also changes the version", async () => {
  const base = await computeDataVersion(fakeSupabase());
  const older = await computeDataVersion(
    fakeSupabase({ scan: "2026-11-25T00:00:00Z" }),
  );
  assert.notEqual(base, older);
});

test("an empty table still contributes a stable token", async () => {
  const empty = {
    from() {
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
          return Promise.resolve({ data: [], error: null });
        },
      };
      return builder;
    },
  };
  const a = await computeDataVersion(empty);
  const b = await computeDataVersion(empty);
  assert.equal(a, b);
  assert.match(a, /^[0-9a-f]{16}$/);
});

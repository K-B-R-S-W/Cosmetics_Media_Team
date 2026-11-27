import assert from "node:assert/strict";
import test from "node:test";

import {
  SNAPSHOT_SCHEMA_VERSION,
  isCurrentSchema,
  readThroughSnapshot,
  withSchemaVersion,
} from "../src/lib/productIntel/snapshots.js";
import { computeVerification } from "../src/lib/productIntel/kpi.js";

function fakeSupabase(stored) {
  const calls = { upserts: [] };
  return {
    calls,
    from(table) {
      if (table === "product_intel_snapshots") {
        return {
          upsert: async (row) => {
            calls.upserts.push({ table, row });
            return { error: null };
          },
          select: () => ({
            eq: () => ({
              eq: () => ({
                limit: async () => ({ data: stored ? [stored] : [], error: null }),
              }),
            }),
          }),
        };
      }
      return {
        select: () => ({
          eq: () => ({
            limit: async () => ({ data: [], error: null }),
          }),
        }),
      };
    },
  };
}

test("an old-schema snapshot is recomputed, never served", async () => {
  const stored = {
    data_version: "v1",
    computed_at: "2026-01-01T00:00:00Z",
    payload: { rows: [{ id: "old" }], schema_version: SNAPSHOT_SCHEMA_VERSION - 1 },
  };
  const supabase = fakeSupabase(stored);
  let computed = 0;
  const result = await readThroughSnapshot(supabase, {
    kind: "overview",
    trustMode: "strict",
    dataVersion: "v1",
    compute: async () => {
      computed += 1;
      return { rows: [{ id: "fresh" }] };
    },
  });
  assert.equal(computed, 1);
  assert.equal(result.source, "live");
  assert.equal(result.payload.rows[0].id, "fresh");
  // The fresh payload is written back WITH the new schema version.
  assert.equal(supabase.calls.upserts.length, 1);
  assert.equal(
    supabase.calls.upserts[0].row.payload.schema_version,
    SNAPSHOT_SCHEMA_VERSION,
  );
});

test("a current-schema snapshot with a matching version is served", async () => {
  const stored = {
    data_version: "v1",
    computed_at: "2026-01-01T00:00:00Z",
    payload: withSchemaVersion({ rows: [{ id: "stored" }] }),
  };
  const supabase = fakeSupabase(stored);
  let computed = 0;
  const result = await readThroughSnapshot(supabase, {
    kind: "overview",
    trustMode: "strict",
    dataVersion: "v1",
    compute: async () => {
      computed += 1;
      return { rows: [{ id: "fresh" }] };
    },
  });
  assert.equal(computed, 0);
  assert.equal(result.source, "snapshot");
  assert.equal(result.payload.rows[0].id, "stored");
});

test("an unstamped snapshot is treated as old", async () => {
  assert.equal(isCurrentSchema({ rows: [] }), false);
  assert.equal(isCurrentSchema(null), false);
  assert.equal(isCurrentSchema(withSchemaVersion({})), true);
});

test("verified-store counts do not collapse when the variant page is short", () => {
  const matches = [
    { id: "m1", state: "accepted", confidence: "barcode_verified", store_id: "s1" },
    { id: "m2", state: "accepted", confidence: "confirmed", system_rule: "name_confirmed", store_id: "s2" },
    { id: "m3", state: "accepted", confidence: "confirmed", reviewed_by: "user-1", store_id: "s3" },
    { id: "m4", state: "pending", confidence: "name_strong", store_id: "s4" },
  ];
  const verification = computeVerification(matches, {
    storeHealth: [{ store_id: "s1" }, { store_id: "s2" }, { store_id: "s3" }, { store_id: "s4" }],
  });
  assert.equal(verification.total, 3);
  assert.equal(verification.barcode, 1);
  assert.equal(verification.rule, 1);
  assert.equal(verification.reviewer, 1);
  assert.equal(verification.stores_with_verified, 3);
  assert.equal(verification.stores_total, 4);
});

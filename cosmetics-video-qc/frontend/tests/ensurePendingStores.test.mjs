import test from "node:test";
import assert from "node:assert/strict";
import { ensurePendingStores, PENDING_STORE_NOTE } from "../src/lib/competitorStore.js";

function fakeDb({ existing = [], failInsert = false } = {}) {
  const inserted = [];
  return {
    inserted,
    from(table) {
      if (table === "product_intel_data_epoch") {
        const chain = { select: () => chain, eq: () => chain, limit: async () => ({ data: [{ epoch: 1 }], error: null }), update: () => chain };
        return chain;
      }
      assert.equal(table, "product_intel_stores");
      return {
        select: () => ({ in: async () => ({ data: existing.map((domain) => ({ domain })), error: null }) }),
        insert: async (rows) => {
          if (failInsert) return { error: { message: "boom" } };
          inserted.push(...rows);
          return { error: null };
        },
      };
    },
  };
}

test("a new website gets one disabled pending store; existing stores are untouched", async () => {
  const db = fakeDb({ existing: ["old.lk"] });
  const out = await ensurePendingStores(db, [
    { name: "Alpha", platform: "instagram", website_domain: "https://www.New.lk/shop" },
    { name: "Alpha", platform: "tiktok", website_domain: "new.lk" },
    { name: "Old", platform: "instagram", website_domain: "old.lk" },
    { name: "NoSite", platform: "instagram" },
  ]);
  assert.equal(out.added, 1);
  assert.equal(db.inserted.length, 1);
  assert.deepEqual(
    { domain: db.inserted[0].domain, notes: db.inserted[0].notes, is_enabled: db.inserted[0].is_enabled, route: db.inserted[0].extraction_route },
    { domain: "new.lk", notes: PENDING_STORE_NOTE, is_enabled: false, route: "custom_generic" },
  );
});

test("a failure never throws into the competitor save", async () => {
  assert.equal((await ensurePendingStores(fakeDb({ failInsert: true }), [{ name: "A", website_domain: "a.lk" }])).added, 0);
  const broken = { from() { throw new Error("down"); } };
  assert.equal((await ensurePendingStores(broken, [{ name: "A", website_domain: "a.lk" }])).added, 0);
});

test("the pending note matches the Python worker's, so the worker recognises the placeholder", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("../../backend/product_intel/store_sync.py", import.meta.url), "utf8");
  const match = source.match(/^PENDING_NOTE = "([^"]+)"/m);
  assert.ok(match, "PENDING_NOTE not found in store_sync.py");
  assert.equal(PENDING_STORE_NOTE, match[1]);
});

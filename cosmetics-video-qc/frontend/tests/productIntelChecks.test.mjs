import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  CHECK_STALE_AFTER_SEC,
  enqueueCheck,
  parseProductLink,
  readCheck,
} from "../src/lib/productIntel/checks.js";
import { buildChanges, buildChangesResponse } from "../src/lib/productIntel/data.js";

const PRODUCT = "11111111-1111-4111-8111-111111111111";
const CHECK = "22222222-2222-4222-8222-222222222222";
const NOW = Date.parse("2026-12-11T06:00:00Z");

/** The few query shapes checks.js uses, over plain arrays. */
function fakeSupabase(tables) {
  return {
    tables,
    from(name) {
      const rows = (tables[name] ||= []);
      const filters = [];
      let patch = null;
      const query = {
        select: () => query,
        order: () => query,
        limit: () => query,
        eq: (column, value) => (filters.push((row) => row[column] === value), query),
        in: (column, values) => (filters.push((row) => values.includes(row[column])), query),
        update: (value) => ((patch = value), query),
        insert: async (row) => {
          const clash =
            name === "product_intel_checks" &&
            rows.some(
              (other) =>
                (other.own_product_id || other.product_handle) ===
                  (row.own_product_id || row.product_handle) &&
                ["queued", "running"].includes(other.status),
            );
          if (clash) return { error: { code: "23505" } };
          rows.push(row);
          return { error: null };
        },
        then: (resolve, reject) => {
          const found = rows.filter((row) => filters.every((keep) => keep(row)));
          if (patch) found.forEach((row) => Object.assign(row, patch));
          return Promise.resolve({ data: found, error: null }).then(resolve, reject);
        },
      };
      return query;
    },
  };
}

const products = () => [{ id: PRODUCT, title: "Serum", handle: "our-serum" }];
const wake = async () => ({ enabled: true, started: true });

test("only a cosmetics.lk product link is accepted", () => {
  assert.equal(parseProductLink("https://cosmetics.lk/products/Our-Serum?variant=1"), "our-serum");
  assert.equal(parseProductLink("www.cosmetics.lk/collections/x/products/our-serum/"), "our-serum");
  assert.equal(parseProductLink("https://essentials.lk/products/our-serum"), null);
  assert.equal(parseProductLink("https://cosmetics.lk.evil.com/products/our-serum"), null);
  assert.equal(parseProductLink("https://cosmetics.lk/collections/all"), null);
  assert.equal(parseProductLink(""), null);
});

test("a double click returns the one active check", async () => {
  const supabase = fakeSupabase({ product_intel_own_products: products() });
  const first = await enqueueCheck({ supabase, productId: PRODUCT, wake, now: NOW });
  const second = await enqueueCheck({
    supabase,
    url: "https://cosmetics.lk/products/our-serum",
    wake,
    now: NOW,
  });
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.check.id, first.check.id);
  assert.equal(supabase.tables.product_intel_checks.length, 1);
});

test("a running check whose worker went away is replaced", async () => {
  const old = new Date(NOW - (CHECK_STALE_AFTER_SEC + 5) * 1000).toISOString();
  const supabase = fakeSupabase({
    product_intel_own_products: products(),
    product_intel_checks: [
      { id: CHECK, own_product_id: PRODUCT, status: "running", heartbeat_at: old },
    ],
  });
  const result = await enqueueCheck({ supabase, productId: PRODUCT, wake, now: NOW });
  assert.equal(result.created, true);
  assert.equal(supabase.tables.product_intel_checks[0].status, "failed");
});

test("a link to a product we do not hold queues one add job", async () => {
  const supabase = fakeSupabase({ product_intel_own_products: products() });
  const url = "https://cosmetics.lk/products/Brand-New";
  const first = await enqueueCheck({ supabase, url, wake, now: NOW });
  const second = await enqueueCheck({ supabase, url, wake, now: NOW });
  assert.equal(first.product, null);
  assert.equal(first.check.own_product_id, null);
  assert.equal(first.check.product_handle, "brand-new");
  assert.equal(second.check.id, first.check.id);
  assert.equal(supabase.tables.product_intel_checks.length, 1);
});

test("an add that never finished runs again; a finished one is just checked", async () => {
  const linked = [{ id: PRODUCT, title: "New", handle: "brand-new", added_via: "link" }];
  const url = "cosmetics.lk/products/brand-new";
  const unfinished = await enqueueCheck({
    supabase: fakeSupabase({ product_intel_own_products: linked }),
    url,
    wake,
  });
  assert.equal(unfinished.check.product_handle, "brand-new");
  const finished = await enqueueCheck({
    supabase: fakeSupabase({
      product_intel_own_products: linked,
      product_intel_checks: [
        { id: CHECK, own_product_id: PRODUCT, product_handle: "brand-new", status: "complete" },
      ],
    }),
    url,
    wake,
  });
  assert.equal(finished.check.own_product_id, PRODUCT);
  assert.equal(finished.check.product_handle, undefined);
});

test("a malformed product id or another site is refused, not queued", async () => {
  const supabase = fakeSupabase({ product_intel_own_products: products() });
  await assert.rejects(
    enqueueCheck({ supabase, url: "https://essentials.lk/products/our-serum", wake }),
    (error) => error.status === 400,
  );
  await assert.rejects(enqueueCheck({ supabase, productId: "p1", wake }), /not found/i);
  assert.equal(supabase.tables.product_intel_checks, undefined);
});

test("a queued check says when it is waiting for a scan", async () => {
  const supabase = fakeSupabase({
    product_intel_checks: [{ id: CHECK, status: "queued" }],
    product_intel_scan_jobs: [{ id: "j", status: "running" }],
  });
  assert.equal((await readCheck({ supabase, checkId: CHECK })).waiting_for_scan, true);
  assert.equal(await readCheck({ supabase, checkId: "nope" }), null);
});

test("the stale-check limit matches the worker's", () => {
  const python = fs.readFileSync(
    new URL("../../backend/product_intel/checks.py", import.meta.url),
    "utf8",
  );
  assert.equal(Number(python.match(/^STALE_AFTER_SEC = (\d+)/m)[1]), CHECK_STALE_AFTER_SEC);
});

test("a queued check reports how long it has waited", async () => {
  const supabase = fakeSupabase({
    product_intel_checks: [
      { id: CHECK, status: "queued", created_at: new Date(NOW - 300_000).toISOString() },
    ],
  });
  assert.equal((await readCheck({ supabase, checkId: CHECK, now: NOW })).queued_for_sec, 300);
});

test("a price change written by a check (no scan_id) is listed in Price Changes", () => {
  const rows = buildChanges({
    events: [
      {
        id: "e1",
        store_id: "s1",
        offer_id: "o1",
        event_type: "price_decrease",
        scan_id: null,
        previous_value: { price: 1000 },
        current_value: { price: 900 },
        change_lkr: -100,
        change_pct: -10,
        observed_at: "2026-12-11T05:00:00Z",
      },
    ],
    offers: [{ id: "o1", title: "Serum" }],
    stores: [{ id: "s1", domain: "essentials.lk" }],
  });
  assert.equal(rows[0].title, "Serum");
  assert.equal(rows[0].store_domain, "essentials.lk");
  const listed = buildChangesResponse(rows, new URLSearchParams());
  assert.equal(listed.rows.length, 1);
});

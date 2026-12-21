import assert from "node:assert/strict";
import { test } from "node:test";

import { buildChanges, buildChangesResponse, buildPriceRows, loadEvents } from "../src/lib/productIntel/data.js";
import {
  backInStockIds,
  lastFullScanByStore,
  mostUrgent,
  offerStatus,
  statusText,
  variantPriority,
} from "../src/lib/productIntel/offerStatus.js";

const NOW = Date.parse("2027-03-01T00:00:00Z");
const at = (daysAgo) => new Date(NOW - daysAgo * 86400000).toISOString();
const offer = (over = {}) => ({ stock_state: "in_stock", observed_at: at(1), preorder: false, ...over });
const status = (over, options = {}) => offerStatus(offer(over), { now: NOW, ...options });
const variant = (over = {}) => ({ stock_state: "in_stock", observed_at: at(1), ...over });
const priority = (ours, ...offers) =>
  variantPriority(variant(ours), offers.map((item) => status(item, { lastFullScanAt: at(1) })), { now: NOW });

test("a read older than 14 days, or unknown stock, is not enough data", () => {
  assert.equal(status({ observed_at: at(14) }).key, "in_stock");
  assert.equal(status({ observed_at: at(14.1) }).key, "not_enough");
  assert.equal(status({ stock_state: "unknown" }).key, "not_enough");
});

test("out of stock turns long at 30 days of observed reads, not of calendar time", () => {
  const out = { stock_state: "out_of_stock" };
  assert.equal(status({ ...out, observed_at: at(0), out_of_stock_since: at(29.9) }).key, "out_of_stock");
  assert.equal(status({ ...out, observed_at: at(0), out_of_stock_since: at(30) }).key, "out_30");
  // Last read 10 days ago, out for 25 days at that read: still not 30.
  assert.equal(status({ ...out, observed_at: at(10), out_of_stock_since: at(35) }).key, "out_of_stock");
});

test("pre-order and low stock come only from what the store published", () => {
  assert.equal(status({ preorder: true }).key, "preorder");
  assert.equal(status({ low_stock_left: 5 }).label, "Low stock (5 left)");
  assert.equal(status({ low_stock_left: 6 }).key, "in_stock");
  assert.equal(status({ low_stock_left: null }).key, "in_stock");
});

test("a removed listing is 'no longer listed' until a scan confirms it gone", () => {
  assert.equal(status({ removed_at: at(60) }).key, "not_listed");
  assert.equal(status({ removed_at: at(60), gone_confirmed_at: at(1) }).key, "gone_30");
  assert.equal(status({ removed_at: at(60) }, { lastFullScanAt: at(20) }).fresh, false);
});

test("status text carries the date it is counted from, in Sri Lanka time", () => {
  const value = status({ removed_at: "2027-02-01T20:00:00Z" });
  assert.equal(statusText(value), "No longer listed since 2 Feb");
});

test("priority: the five answers", () => {
  const out = { stock_state: "out_of_stock" };
  assert.equal(priority(out, {}), "restock");
  assert.equal(priority(out, { low_stock_left: 2 }), "restock");
  assert.equal(priority(out, out), "normal");
  assert.equal(priority({}, {}), "normal");
  assert.equal(priority({}, out, { removed_at: at(3) }), "opportunity");
  assert.equal(priority({}, { low_stock_left: 2 }, out), "scarce");
  assert.equal(priority({}, { preorder: true }), "scarce");
});

test("priority says not enough data whenever an unread listing could change it", () => {
  const stale = { observed_at: at(30) };
  assert.equal(priority({}), "not_enough");
  assert.equal(priority({}, { stock_state: "out_of_stock" }, stale), "not_enough");
  assert.equal(priority({ stock_state: "out_of_stock" }, stale), "not_enough");
  // A confirmed in-stock competitor settles it, whatever the unread one says.
  assert.equal(priority({}, {}, stale), "normal");
  assert.equal(priority({ stock_state: "out_of_stock" }, {}, stale), "restock");
  assert.equal(priority({ stock_state: "unknown" }, {}), "not_enough");
  assert.equal(priority({ observed_at: at(15) }, {}), "not_enough");
});

test("the most urgent variant speaks for the product", () => {
  assert.equal(mostUrgent(["normal", "restock", "opportunity"]), "restock");
  assert.equal(mostUrgent([]), "not_enough");
});

test("only complete full scans count, and the badge lasts 7 days", () => {
  const scans = [
    { store_id: "a", status: "complete", scope: "full_catalogue", finished_at: at(9) },
    { store_id: "a", status: "complete", scope: "tracked", finished_at: at(1) },
    { store_id: "a", status: "partial", scope: "full_catalogue", finished_at: at(1) },
  ];
  assert.deepEqual(lastFullScanByStore(scans), { a: at(9) });
  const events = [
    { event_type: "back_in_stock", offer_id: "1", observed_at: at(7) },
    { event_type: "back_in_stock", offer_id: "2", observed_at: at(8) },
  ];
  assert.deepEqual([...backInStockIds(events, NOW)], ["1"]);
});

const stores = [{ id: "own", domain: "us.lk", is_own: true }, { id: "s1", domain: "a.lk" }];
const ownVariants = [{ id: "v1", own_product_id: "p1", title: "Serum", ...variant({ stock_state: "out_of_stock" }), effective_price_lkr: 1000 }];
const offers = [
  { id: "o1", store_id: "s1", title: "Serum", ...offer(), effective_price_lkr: 900, currency: "LKR" },
  { id: "o2", store_id: "s1", title: "Other", ...offer({ preorder: true }), effective_price_lkr: 500, currency: "LKR" },
];
const matches = [
  { id: "m1", own_variant_id: "v1", offer_id: "o1", store_id: "s1", state: "accepted", confidence: "confirmed", evidence: { edition: { relation: "same" } } },
];

test("price rows carry the priority and each listing its status", () => {
  const [row] = buildPriceRows({
    ownProducts: [{ id: "p1", title: "Serum" }],
    ownVariants,
    matches,
    offers,
    stores,
    now: NOW,
  });
  assert.equal(row.priority, "restock");
  assert.equal(row.variants[0].offers[0].status.key, "in_stock");
});

test("price changes show their status, priority only for our matched products, and filter on both", () => {
  const events = [
    { id: "e1", offer_id: "o1", store_id: "s1", event_type: "low_stock", observed_at: at(1) },
    { id: "e2", offer_id: "o2", store_id: "s1", event_type: "preorder_started", observed_at: at(1) },
  ];
  const rows = buildChanges({ events, offers, matches, stores, ownVariants, now: NOW });
  assert.deepEqual(rows.map((row) => [row.their_status.key, row.priority]), [["in_stock", "restock"], ["preorder", null]]);
  const filtered = (query) => buildChangesResponse(rows, new URLSearchParams(query)).rows.map((row) => row.id);
  assert.deepEqual(filtered("priority=restock"), ["e1"]);
  assert.deepEqual(filtered("theirStatus=preorder"), ["e2"]);
});

test("with no dates chosen, the selected period still applies", () => {
  const rows = [1, 10, 45].map((days) => ({ id: `d${days}`, observed_at: at(days) }));
  const ids = (query) => buildChangesResponse(rows, new URLSearchParams(query), { now: NOW }).rows.map((row) => row.id);
  assert.deepEqual(ids(""), ["d1", "d10"]);
  assert.deepEqual(ids("range=7d"), ["d1"]);
  assert.deepEqual(ids("range=custom"), ["d1", "d10", "d45"]);
  assert.deepEqual(ids("to=2027-01-20"), ["d45"]);
});

test("a burst of status events cannot push price changes out of the list", async () => {
  const table = [
    { id: "old-price", event_type: "price_decrease", observed_at: at(5) },
    ...Array.from({ length: 8 }, (_, n) => ({ id: `s${n}`, event_type: "out_30_days", observed_at: at(1) })),
  ];
  const supabase = {
    from() {
      let rows = [...table];
      let head = false;
      const query = {
        select: (_columns, options = {}) => { head = Boolean(options.head); return query; },
        in: (column, values) => { rows = rows.filter((row) => values.includes(row[column])); return query; },
        order: () => query,
        range: (from, to) => { rows = rows.slice(from, to + 1); return query; },
        then: (resolve) => resolve(head ? { count: rows.length, error: null } : { data: rows, error: null }),
      };
      return query;
    },
  };
  const ids = async (options) => (await loadEvents(supabase, options)).map((row) => row.id);
  assert.deepEqual(await ids({ limit: 3 }), ["old-price"]);
  const both = await ids({ limit: 3, statusLimit: 4 });
  assert.equal(both.length, 5);
  assert.equal(both.at(-1), "old-price", "newest first across both sets");
});

import test from "node:test";
import assert from "node:assert/strict";

import {
  SWITCH_FIELDS,
  buildCompetitorRecords,
  createSupabaseCompetitorStore,
  isMissingSwitchColumn,
} from "../src/lib/competitorStore.js";
import { buildBrandViews } from "../src/lib/competitorSettings.js";
import {
  brandDomains,
  escapeLike,
  matchingCheckRunIds,
  purge,
} from "../src/lib/competitorPurge.js";

const entry = (extra = {}) => ({ name: "Alpha", instagram_handle: "instagram.com/alpha", active: 1, ...extra });

test("records carry the four switches only when the caller supplied one", () => {
  const plain = buildCompetitorRecords([entry()]).records[0];
  for (const field of SWITCH_FIELDS) assert.equal(field in plain, false, field);

  const withSwitch = buildCompetitorRecords([entry({ is_direct: false })]).records[0];
  assert.equal(withSwitch.is_direct, false);
  assert.equal(withSwitch.show_social, true);
  assert.equal(withSwitch.show_ads, true);
  assert.equal(withSwitch.show_product_intel, true);
});

test("every platform row of a brand gets the same switches", () => {
  const { records } = buildCompetitorRecords([
    entry({ tiktok_handle: "tiktok.com/@alpha", show_ads: false }),
  ]);
  assert.equal(records.length, 2);
  assert.ok(records.every((record) => record.show_ads === false));
});

test("brand views expose the switches; missing columns mean ON / direct", () => {
  const [oldBrand] = buildBrandViews([{ id: "1", name: "Old", platform: "instagram", handle: "h", is_active: true }]);
  assert.equal(oldBrand.is_direct, true);
  assert.equal(oldBrand.show_social, true);
  const [brand] = buildBrandViews([
    { id: "1", name: "B", platform: "instagram", handle: "h1", is_active: true, is_direct: false },
    { id: "2", name: "B", platform: "tiktok", handle: "h2", is_active: true, show_ads: false },
  ]);
  assert.equal(brand.is_direct, false);
  assert.equal(brand.show_ads, false);
  assert.equal(brand.show_social, true);
});

test("a database without migration 072 still saves: the switch columns are dropped and retried", async () => {
  const attempts = [];
  const supabase = {
    from() {
      return {
        upsert(rows) {
          attempts.push(rows);
          const hasSwitch = rows.some((row) => "is_direct" in row);
          return Promise.resolve({
            error: hasSwitch ? { message: 'column "is_direct" of relation "competitors" does not exist' } : null,
          });
        },
      };
    },
  };
  const result = await createSupabaseCompetitorStore(supabase).save([entry({ is_direct: false })]);
  assert.equal(result.saved, 1);
  assert.equal(attempts.length, 2);
  assert.ok(attempts[1].every((row) => !("is_direct" in row)));
});

test("an unrelated upsert error is not swallowed", async () => {
  const supabase = { from: () => ({ upsert: () => Promise.resolve({ error: { message: "boom" } }) }) };
  await assert.rejects(() => createSupabaseCompetitorStore(supabase).save([entry({ is_direct: false })]), /boom/);
  assert.equal(isMissingSwitchColumn({ message: "boom" }), false);
});

test("escapeLike makes a brand name literal for ILIKE", () => {
  assert.equal(escapeLike("50%_off\\"), "50\\%\\_off\\\\");
});

test("check runs are matched on competitor row ids (plain or object form)", () => {
  const runs = [
    { id: "r1", competitor_ids: ["a", "b"] },
    { id: "r2", competitor_ids: [{ id: "c" }] },
    { id: "r3", competitor_ids: ["z"] },
    { id: "r4", competitor_ids: null },
  ];
  assert.deepEqual(matchingCheckRunIds(runs, ["b", "c"]).map((r) => r.id), ["r1", "r2"]);
});

test("brand domains merge the website and alternates of every row", () => {
  assert.deepEqual(
    brandDomains([{ website_domain: "https://www.Alpha.lk/", alternate_domains: ["alpha.com"] }, { website_domain: "alpha.lk" }]),
    ["alpha.lk", "alpha.com"],
  );
});

/** A scriptable Supabase double for the purge orchestration. */
function purgeDouble({ isOwn = false, rows, runs = [], jobs = [], stores = [] } = {}) {
  const log = [];
  const brandRows = rows || [{ id: "11111111-1111-1111-1111-111111111111", name: "Alpha", is_own: isOwn, website_domain: "alpha.lk", alternate_domains: [] }];
  function builder(table) {
    const state = { table, filters: [], op: "select" };
    const api = {
      select() { return api; },
      update(values) { state.op = "update"; state.values = values; return api; },
      delete() { state.op = "delete"; return api; },
      eq(column, value) { state.filters.push(["eq", column, value]); return api; },
      in(column, value) { state.filters.push(["in", column, value]); return api; },
      ilike(column, value) { state.filters.push(["ilike", column, value]); return api; },
      maybeSingle() { return Promise.resolve({ data: brandRows[0], error: null }); },
      then(resolve) {
        log.push({ ...state });
        let data = [];
        if (state.op === "select") {
          if (table === "competitors") data = brandRows;
          if (table === "competitor_check_runs") data = runs;
          if (table === "product_intel_stores") data = stores;
          if (table === "product_intel_scan_jobs") {
            const wantsRunning = state.filters.some((f) => f[1] === "status" && f[2] === "running");
            data = wantsRunning ? [] : jobs;
          }
        }
        return Promise.resolve({ data, error: null }).then(resolve);
      },
    };
    return api;
  }
  return {
    log,
    from: builder,
    rpc(name, args) { log.push({ rpc: name, args }); return Promise.resolve({ data: { posts: 2, competitor_rows: 1 }, error: null }); },
  };
}

test("purge stops queued work, calls the database function twice and sums the counts", async () => {
  const db = purgeDouble({
    runs: [{ id: "run-1", status: "queued", competitor_ids: ["11111111-1111-1111-1111-111111111111"] }],
    stores: [{ id: "s1", domain: "alpha.lk", is_own: false }],
    jobs: [{ id: "j1", status: "queued" }],
  });
  const result = await purge(db, "11111111-1111-1111-1111-111111111111", { waitMs: 0, pollMs: 1, settleMs: 0 });
  const rpcs = db.log.filter((entry) => entry.rpc);
  assert.equal(rpcs.length, 2);
  assert.deepEqual(rpcs[0].args, { p_name: "Alpha", p_domains: ["alpha.lk"] });
  assert.equal(result.counts.posts, 4);
  assert.equal(result.counts.competitor_rows, 2);
  assert.deepEqual(result.stopped, { checkRuns: 1, scanJobs: 1 });
  const cancels = db.log.filter((entry) => entry.op === "update");
  assert.ok(cancels.some((c) => c.table === "competitor_check_runs" && c.values.status === "cancelled"));
  assert.ok(cancels.some((c) => c.table === "product_intel_scan_jobs" && c.values.status === "stopped"));
});

test("an own brand only loses its row: no purge function, nothing else", async () => {
  const db = purgeDouble({ isOwn: true });
  const result = await purge(db, "11111111-1111-1111-1111-111111111111", { waitMs: 0, settleMs: 0 });
  assert.equal(result.ownBrand, true);
  assert.equal(db.log.filter((entry) => entry.rpc).length, 0);
  assert.ok(db.log.some((entry) => entry.op === "delete" && entry.table === "competitors"));
});

test("a database error from the purge function is surfaced, never reported as success", async () => {
  const db = purgeDouble();
  db.rpc = () => Promise.resolve({ data: null, error: { message: "function does not exist" } });
  await assert.rejects(() => purge(db, "11111111-1111-1111-1111-111111111111", { waitMs: 0, settleMs: 0 }), /function does not exist/);
});

test("an unknown id is reported as not found", async () => {
  const db = purgeDouble();
  const original = db.from;
  db.from = (table) => {
    const api = original(table);
    api.maybeSingle = () => Promise.resolve({ data: null, error: null });
    return api;
  };
  assert.deepEqual(await purge(db, "22222222-2222-2222-2222-222222222222"), { notFound: true });
});

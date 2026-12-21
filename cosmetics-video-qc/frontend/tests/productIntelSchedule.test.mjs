import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDueProductIntelRun, normalizeScheduleValue, scheduleValueAfterSave, scheduleValueAfterRun,
} from "../src/lib/competitorSchedule.js";
import { enqueueDueProductIntel } from "../src/lib/productIntelCron.js";

// 2026-11-15 is a Sunday (weekday 0), 10:00 Sri Lanka time.
const SUNDAY = Date.parse("2026-11-15T04:30:00Z");
const base = { enabled: true, weekday: 0, scan_product_intel: true };

test("off by default, and a schedule without the box never queues Product Intel", () => {
  assert.equal(normalizeScheduleValue({}).scan_product_intel, false);
  assert.equal(buildDueProductIntelRun({ enabled: true, weekday: 0 }, SUNDAY), null);
});

test("due on its weekday once per day, and only when the schedule is enabled", () => {
  assert.deepEqual(buildDueProductIntelRun(base, SUNDAY), { markProductIntel: true });
  assert.equal(buildDueProductIntelRun({ ...base, enabled: false }, SUNDAY), null);
  assert.equal(buildDueProductIntelRun({ ...base, weekday: 3 }, SUNDAY), null);
  const stamped = scheduleValueAfterRun(base, { markProductIntel: true }, SUNDAY);
  assert.equal(buildDueProductIntelRun(stamped, SUNDAY + 3600_000), null);
});

test("saving keeps the flag and stamps the slot so the same day cannot fire", () => {
  const saved = scheduleValueAfterSave({ enabled: true, weekday: 0, scanProductIntel: true, now: SUNDAY });
  assert.equal(saved.scan_product_intel, true);
  assert.ok(saved.last_product_intel_enqueued_at);
  assert.equal(scheduleValueAfterSave({ enabled: true, weekday: 0, now: SUNDAY }).scan_product_intel, false);
});

function fakeSupabase(stores, writes) {
  return {
    from(table) {
      const q = {
        select: () => q, eq: () => q,
        then: (resolve) => resolve({ data: table === "product_intel_stores" ? stores : [], error: null }),
        upsert: (row) => { writes.push({ table, row }); return Promise.resolve({ error: null }); },
      };
      return q;
    },
  };
}

test("on the weekly day it queues one full scan over every enabled store and stamps the slot", async () => {
  const writes = [];
  const calls = [];
  const stores = [{ id: "own", is_own: true }, { id: "a" }, { id: "b" }];
  const result = await enqueueDueProductIntel({
    supabase: fakeSupabase(stores, writes), value: base, now: SUNDAY,
    enqueue: async (args) => { calls.push(args); return { scan: { id: "s1" }, jobs_created: 2 }; },
  });
  assert.equal(result.enqueued, 1);
  assert.deepEqual(calls[0].storeIds, ["own", "a", "b"]);
  assert.equal(calls[0].mode, "full_catalogue");
  assert.equal(calls[0].scope, "full_catalogue");
  assert.equal(writes[0].row.key, "competitor_schedule");
  assert.ok(writes[0].row.value.last_product_intel_enqueued_at);
});

test("a failed enqueue leaves the slot open; nothing due does nothing", async () => {
  const writes = [];
  const failed = await enqueueDueProductIntel({
    supabase: fakeSupabase([{ id: "a" }], writes), value: base, now: SUNDAY,
    enqueue: async () => { throw new Error("boom"); },
  });
  assert.equal(failed.reason, "enqueue_failed");
  assert.equal(writes.length, 0);
  const idle = await enqueueDueProductIntel({ supabase: fakeSupabase([], writes), value: { enabled: true, weekday: 0 }, now: SUNDAY });
  assert.equal(idle.reason, "not_due");
});

const MONDAY = SUNDAY + 24 * 3600_000;
function withDaily(stores, domains) {
  const base = fakeSupabase(stores, []);
  return {
    from(table) {
      if (table !== "settings") return base.from(table);
      const q = {
        select: () => q, eq: () => q,
        then: (resolve) => resolve({ data: [{ value: { daily_domains: domains } }], error: null }),
        upsert: () => Promise.resolve({ error: null }),
      };
      return q;
    },
  };
}
const mixed = [{ id: "d", domain: "daily.lk" }, { id: "w", domain: "weekly.lk" }];

test("daily stores are scanned on the other days, weekly stores only on the weekday", async () => {
  const run = async (now) => {
    const calls = [];
    const result = await enqueueDueProductIntel({
      supabase: withDaily(mixed, ["www.daily.lk"]), value: base, now,
      enqueue: async (args) => { calls.push(args.storeIds); return {}; },
    });
    return { reason: result.reason, calls };
  };
  assert.deepEqual(await run(MONDAY), { reason: "enqueued", calls: [["d"]] });
  assert.deepEqual(await run(SUNDAY), { reason: "enqueued", calls: [["d", "w"]] });
});

test("a daily run stays a tracked scan of competitor stores only", async () => {
  const calls = [];
  await enqueueDueProductIntel({
    supabase: withDaily([{ id: "own", is_own: true, domain: "daily.lk" }, ...mixed], ["daily.lk"]),
    value: base,
    now: MONDAY,
    enqueue: async (args) => { calls.push(args); return {}; },
  });
  assert.deepEqual([calls[0].storeIds, calls[0].mode, calls[0].scope], [["d"], "tracked", "tracked"]);
});

test("our own store on its own queues nothing", async () => {
  const result = await enqueueDueProductIntel({
    supabase: fakeSupabase([{ id: "own", is_own: true }], []), value: base, now: SUNDAY,
    enqueue: async () => ({}),
  });
  assert.equal(result.reason, "no_enabled_stores");
});

test("without daily stores nothing changes on the other days", async () => {
  const result = await enqueueDueProductIntel({ supabase: withDaily(mixed, []), value: base, now: MONDAY });
  assert.equal(result.reason, "not_due");
});

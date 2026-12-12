import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { fetchSubscribers, runYoutubeSubscriberSnapshots, youtubeLookupParam } from "../src/lib/youtubeSubscribers.js";

const NOW = Date.parse("2026-12-13T20:00:00Z");

function fakeSupabase({ channels = [], recent = [], savedKey = "saved-key", insertError = null } = {}) {
  const inserted = [];
  const client = {
    inserted,
    from(table) {
      const state = { table };
      const chain = {
        select: () => chain,
        eq: () => chain,
        not: () => chain,
        gte: () => chain,
        maybeSingle: async () => ({ data: savedKey ? { value: { YOUTUBE_API_KEY: savedKey } } : null }),
        insert: async (row) => { inserted.push(row); return { error: insertError }; },
        then: (resolve) => resolve({
          data: state.table === "competitors" ? channels : recent,
          error: null,
        }),
      };
      return chain;
    },
  };
  return client;
}

const ok = (subscriberCount, extra = {}) => ({ status: 200, json: async () => ({ items: [{ statistics: { subscriberCount: String(subscriberCount), videoCount: "10", ...extra } }] }) });

test("lookup resolves handles, channel ids, custom URLs and rejects junk", () => {
  assert.deepEqual(youtubeLookupParam("https://youtube.com/@kikibeautyceylon"), { forHandle: "@kikibeautyceylon" });
  assert.deepEqual(youtubeLookupParam("https://www.youtube.com/channel/UCPQp8TxqJ2PYTgb_H-xdNvA"), { id: "UCPQp8TxqJ2PYTgb_H-xdNvA" });
  assert.deepEqual(youtubeLookupParam("https://www.youtube.com/CosmeticsBeautyMantra"), { forHandle: "@CosmeticsBeautyMantra" });
  assert.equal(youtubeLookupParam("https://youtube.com/a/b/c"), null);
  assert.equal(youtubeLookupParam(""), null);
});

test("fetchSubscribers classifies ok, hidden, not found, quota and errors", async () => {
  assert.equal((await fetchSubscribers("@a", "k", async () => ok(500))).subscribers, 500);
  assert.equal((await fetchSubscribers("@a", "k", async () => ok(0, { hiddenSubscriberCount: true }))).status, "hidden");
  assert.equal((await fetchSubscribers("@a", "k", async () => ({ status: 200, json: async () => ({ items: [] }) }))).status, "not_found");
  assert.equal((await fetchSubscribers("@a", "k", async () => ({ status: 403, json: async () => ({ error: { errors: [{ reason: "quotaExceeded" }] } }) }))).status, "quota");
  assert.equal((await fetchSubscribers("@a", "k", async () => ({ status: 500, json: async () => ({}) }))).status, "error");
  assert.equal((await fetchSubscribers("@a", "k", async () => { throw new Error("net"); })).status, "error");
});

test("the daily run saves one snapshot per fresh channel and skips recent ones", async () => {
  const db = fakeSupabase({
    channels: [{ id: "c1", name: "A", profile_url: "https://youtube.com/@a" }, { id: "c2", name: "B", profile_url: "https://youtube.com/@b" }],
    recent: [{ competitor_id: "c2" }],
  });
  const calls = [];
  const summary = await runYoutubeSubscriberSnapshots({ supabase: db, now: NOW, env: {}, fetchImpl: async (url) => { calls.push(String(url)); return ok(1234); } });
  assert.equal(summary.saved, 1);
  assert.equal(summary.skippedRecent, 1);
  assert.equal(calls.length, 1);
  assert.equal(db.inserted[0].followers, 1234);
  assert.equal(db.inserted[0].platform, "youtube");
  assert.match(db.inserted[0].capture_id, /^[0-9a-f-]{36}$/);
});

test("no key, quota and insert failures never throw", async () => {
  const noKey = await runYoutubeSubscriberSnapshots({ supabase: fakeSupabase({ savedKey: "", channels: [{ id: "c1", profile_url: "@a" }] }), env: {}, fetchImpl: async () => { throw new Error("must not be called"); } });
  assert.equal(noKey.reason, "no_api_key");
  assert.equal(noKey.saved, 0);

  const quota = await runYoutubeSubscriberSnapshots({
    supabase: fakeSupabase({ channels: [{ id: "c1", profile_url: "@a" }, { id: "c2", profile_url: "@b" }] }),
    now: NOW, env: {},
    fetchImpl: async () => ({ status: 403, json: async () => ({ error: { errors: [{ reason: "quotaExceeded" }] } }) }),
  });
  assert.equal(quota.quotaStopped, true);
  assert.equal(quota.saved, 0);

  const failedInsert = await runYoutubeSubscriberSnapshots({
    supabase: fakeSupabase({ channels: [{ id: "c1", profile_url: "@a" }], insertError: { message: "x" } }),
    now: NOW, env: {}, fetchImpl: async () => ok(5),
  });
  assert.equal(failedInsert.failed, 1);

  const broken = await runYoutubeSubscriberSnapshots({ supabase: null, env: {} });
  assert.equal(broken.ran, false);
});

test("the daily YouTube step never touches Fly, the worker or Apify", () => {
  const source = readFileSync(new URL("../src/lib/youtubeSubscribers.js", import.meta.url), "utf8");
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(code, /wakeWorker|fly\.io|machines|apify/i);
  const route = readFileSync(new URL("../src/app/api/cron/competitor-scan/route.js", import.meta.url), "utf8");
  assert.match(route, /runYoutubeSubscriberSnapshots/);
});

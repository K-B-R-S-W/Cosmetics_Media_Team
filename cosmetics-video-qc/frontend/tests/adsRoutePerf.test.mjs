import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
process.env.ON_DEMAND_WAKE = "off";

const { GET } = await import("../src/app/api/competitors/ads/route.js");

const ADS = [
  {
    id: "ad-1", competitor_name: "Alpha", platform: "meta", source: null,
    ad_text: "one", last_seen_at: "2026-11-18T10:00:00Z", captured_at: "2026-11-18T10:00:00Z",
    start_date: "2026-11-01", end_date: null, is_active: true, metrics: {}, raw_json: {},
    creative_urls: [], image_urls: [], publisher_platforms: [],
  },
  {
    id: "ad-2", competitor_name: "Alpha", platform: "meta", source: null,
    ad_text: "two", last_seen_at: "2026-11-17T10:00:00Z", captured_at: "2026-11-17T10:00:00Z",
    start_date: "2026-11-02", end_date: null, is_active: true, metrics: {}, raw_json: {},
    creative_urls: [], image_urls: [], publisher_platforms: [],
  },
];
const SNAPSHOTS = ADS.map((ad) => ({
  ad_id: ad.id, capture_id: "cap-1", captured_at: "2026-11-18T10:00:00Z", ads_per_competitor: 10,
}));

function json(body, status = 200, headers = {}) {
  return new Response(JSON.stringify(body), {
    status, headers: { "content-type": "application/json", ...headers },
  });
}

function installFetch(state, { failVisible = false } = {}) {
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(typeof input === "string" ? input : input.url));
    const table = url.pathname.split("/").pop();
    const method = (init.method || "GET").toUpperCase();
    state.active += 1;
    if (state.active === 1) state.waves += 1;
    state.maxActive = Math.max(state.maxActive, state.active);
    try {
      await new Promise((resolve) => setImmediate(resolve));
      if (table === "competitors") return json([{ name: "Alpha", is_own: false }]);
      if (table === "competitor_ad_snapshots") return json(SNAPSHOTS);
      if (table === "competitor_ads") {
        if (method === "HEAD") return json([], 200, { "content-range": "0-1/2" });
        if (failVisible && !url.searchParams.get("competitor_name")) {
          return json({ message: "sensitive database detail" }, 500);
        }
        return json(ADS);
      }
      return json([]);
    } finally {
      state.active -= 1;
    }
  };
}

test("the ads route reads independent work in waves and stays shallow", async () => {
  const state = { active: 0, maxActive: 0, waves: 0 };
  installFetch(state);
  const response = await GET(new Request("http://localhost/api/competitors/ads?platform=all&status=all&scope=all"));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ads.length, 2);
  assert.ok(state.maxActive >= 2, "the independent reads overlap");
  assert.ok(state.waves <= 3, `expected at most three waves, saw ${state.waves}`);
  assert.match(response.headers.get("server-timing") || "", /visible;dur=/);
  assert.match(response.headers.get("server-timing") || "", /count;dur=/);
  assert.equal(response.headers.get("cache-control"), "no-store");
});

test("countsOnly groupBy competitor returns counts instead of a ReferenceError", async () => {
  const state = { active: 0, maxActive: 0, waves: 0 };
  installFetch(state);
  const response = await GET(new Request(
    "http://localhost/api/competitors/ads?countsOnly=1&groupBy=competitor&platform=all&status=all&scope=all",
  ));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.counts.Alpha, 2);
  assert.match(response.headers.get("cache-control") || "", /max-age=30/);
});

test("an ads failure is generic and does not leak the database text", async () => {
  const state = { active: 0, maxActive: 0, waves: 0 };
  installFetch(state, { failVisible: true });
  const response = await GET(new Request("http://localhost/api/competitors/ads?platform=all&status=all"));
  assert.equal(response.status, 500);
  const text = await response.text();
  assert.doesNotMatch(text, /sensitive database detail/);
  assert.match(text, /requestId/);
});

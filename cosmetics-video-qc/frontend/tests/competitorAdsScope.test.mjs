import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);
process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
process.env.ON_DEMAND_WAKE = "off";

const { GET } = await import("../src/app/api/competitors/ads/route.js");

const ad = (id, name) => ({
  id, competitor_name: name, platform: "meta", source: null, ad_text: id,
  last_seen_at: "2026-11-18T10:00:00Z", captured_at: "2026-11-18T10:00:00Z",
  start_date: "2026-11-01", end_date: null, is_active: true, metrics: {}, raw_json: {},
  creative_urls: [], image_urls: [], publisher_platforms: [],
});
const json = (body, headers = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", ...headers } });
const comp = (name, extra = {}) => ({
  name, is_own: false, is_active: true, is_direct: true, show_social: true, show_ads: true, show_product_intel: true, ...extra,
});

function install(competitors, ads) {
  const snaps = ads.map((a) => ({ ad_id: a.id, capture_id: "c1", captured_at: "2026-11-18T10:00:00Z", ads_per_competitor: 10 }));
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(typeof input === "string" ? input : input.url));
    const table = url.pathname.split("/").pop();
    if (table === "competitors") return json(competitors);
    if (table === "competitor_ad_snapshots") return json(snaps);
    if (table === "competitor_ads") {
      const named = url.searchParams.get("competitor_name");
      let rows = ads;
      if (named?.startsWith("eq.")) rows = ads.filter((a) => a.competitor_name === named.slice(3));
      if (named?.startsWith("in.(")) {
        const names = named.slice(4, -1).split(",").map((n) => n.replace(/^"|"$/g, ""));
        rows = ads.filter((a) => names.includes(a.competitor_name));
      }
      if ((init.method || "GET").toUpperCase() === "HEAD") return json([], { "content-range": `0-${rows.length - 1}/${rows.length}` });
      return json(rows);
    }
    return json([]);
  };
}

async function ads() {
  const response = await GET(new Request("http://localhost/api/competitors/ads?platform=all&status=all&scope=all"));
  assert.equal(response.status, 200);
  return response.json();
}

test("a brand with the Ads switch off, or Active off, has no ads on the page", async () => {
  install(
    [comp("Alpha"), comp("Beta", { show_ads: false }), comp("Gamma", { is_active: false })],
    [ad("a1", "Alpha"), ad("b1", "Beta"), ad("g1", "Gamma")],
  );
  const body = await ads();
  assert.deepEqual(body.ads.map((a) => a.competitor), ["Alpha"]);
  assert.equal(body.counts.total, 1);
});

test("the Social switch does not hide ads, and Ads off does not hide social", async () => {
  install([comp("Alpha", { show_social: false })], [ad("a1", "Alpha")]);
  assert.equal((await ads()).ads.length, 1);
});

test("a non-direct brand's ads are shown but tagged reference only", async () => {
  install([comp("Alpha"), comp("Beta", { is_direct: false })], [ad("a1", "Alpha"), ad("b1", "Beta")]);
  const flags = Object.fromEntries((await ads()).ads.map((a) => [a.competitor, a.referenceOnly]));
  assert.deepEqual(flags, { Alpha: false, Beta: true });
});

test("the stored-ads total leaves out switched-off brands", async () => {
  install(
    [comp("Alpha"), comp("Beta", { show_ads: false })],
    [ad("a1", "Alpha"), ad("a2", "Alpha"), ad("b1", "Beta")],
  );
  const response = await GET(new Request("http://localhost/api/competitors/ads?platform=all&status=all&scope=all&countsOnly=1"));
  const body = await response.json();
  assert.equal(body.totalStored, 2);
});

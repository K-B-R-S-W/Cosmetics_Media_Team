import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);
process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
process.env.ON_DEMAND_WAKE = "off";

const { GET } = await import("../src/app/api/competitors/route.js");

const json = (payload, headers = {}) =>
  new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json", ...headers } });

const uuid = (i) => `00000000-0000-4000-8000-${i.toString(16).padStart(12, "0")}`;
const post = (i, name) => ({
  id: uuid(i), platform: "instagram", competitor_name: name, post_url: `https://x/${i}`,
  posted_at: new Date(Date.UTC(2026, 0, 1) - i * 60_000).toISOString(), post_date: null, content_type: null,
  likes: 10, views: 100, comments: 1, shares: 1, saves: 0, caption: "", hashtags: [], media_urls: [],
});

function install(competitors, posts) {
  globalThis.fetch = async (input) => {
    const url = new URL(String(typeof input === "string" ? input : input.url));
    const table = url.pathname.split("/").pop();
    if (table === "competitors") {
      // The scope query asks for the switch columns; the page query does not.
      return json(competitors);
    }
    if (table === "competitor_posts") {
      const idFilter = url.searchParams.get("id");
      if (idFilter?.startsWith("in.(")) {
        const ids = new Set(idFilter.slice(4, -1).split(","));
        return json(posts.filter((p) => ids.has(p.id)));
      }
      const platform = url.searchParams.get("platform");
      let rows = posts;
      if (platform?.startsWith("eq.")) rows = rows.filter((p) => p.platform === platform.slice(3));
      for (const column of ["posted_at", "post_date"]) {
        const value = url.searchParams.get(column);
        if (value === "is.null") rows = rows.filter((p) => p[column] == null);
        if (value === "not.is.null") rows = rows.filter((p) => p[column] != null);
      }
      const offset = Number(url.searchParams.get("offset") || 0);
      const limit = Number(url.searchParams.get("limit") || 1000);
      if (input.method === "HEAD" || url.searchParams.get("select") === "id") {
        return json(rows.slice(offset, offset + limit), { "content-range": `0-${rows.length - 1}/${rows.length}` });
      }
      return json(rows.slice(offset, offset + limit));
    }
    return json([]);
  };
}

const row = (name, extra = {}) => ({
  name, platform: "instagram", handle: name.toLowerCase(), profile_url: "", is_active: true, is_own: false,
  is_direct: true, show_social: true, show_ads: true, show_product_intel: true, ...extra,
});

async function names(query = "") {
  const response = await GET(new Request(`http://localhost/api/competitors?limit=all&platform=all${query}`));
  assert.equal(response.status, 200);
  return response.json();
}

test("a brand switched off is gone from the feed, the total and the platform counts", async () => {
  install(
    [row("Alpha"), row("Beta", { show_social: false }), row("Gamma", { is_active: false })],
    [post(1, "Alpha"), post(2, "Beta"), post(3, "Gamma"), post(4, "Alpha")],
  );
  const data = await names();
  assert.deepEqual(data.posts.map((p) => p.competitor).sort(), ["Alpha", "Alpha"]);
  assert.equal(data.total, 2);
  assert.equal(data.postsIngested, 2);
  assert.equal(data.platformCounts.instagram, 2);
});

test("a non-direct brand is still shown but tagged reference only", async () => {
  install([row("Alpha"), row("Beta", { is_direct: false })], [post(1, "Alpha"), post(2, "Beta")]);
  const data = await names();
  const byBrand = Object.fromEntries(data.posts.map((p) => [p.competitor, p.referenceOnly]));
  assert.deepEqual(byBrand, { Alpha: false, Beta: true });
});

test("with every brand on, nothing changes: all posts, none reference only", async () => {
  install([row("Alpha"), row("Beta")], [post(1, "Alpha"), post(2, "Beta")]);
  const data = await names();
  assert.equal(data.posts.length, 2);
  assert.ok(data.posts.every((p) => p.referenceOnly === false));
});

test("the per-competitor counts used by the pickers also skip hidden brands", async () => {
  install([row("Alpha"), row("Beta", { is_active: false })], [post(1, "Alpha"), post(2, "Beta")]);
  const data = await names("&countsOnly=1&groupBy=competitor");
  assert.equal(data.total, 1);
});

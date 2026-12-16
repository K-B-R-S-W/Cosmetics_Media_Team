import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyClearedFields,
  buildCompetitorRecords,
  restoreRemovedRows,
} from "../src/lib/competitorStore.js";
import { buildBrandViews } from "../src/lib/competitorSettings.js";

/** An in-memory `competitors` table: update().eq()/.like() only. There is no delete on purpose. */
function fakeDb(rows) {
  const from = () => ({
    update(patch) {
      const filters = [];
      const query = {
        eq(column, value) { filters.push((row) => row[column] === value); return query; },
        like(column, pattern) { filters.push((row) => String(row[column]).startsWith(pattern.slice(0, -1))); return query; },
        then(resolve) {
          for (const row of rows) if (filters.every((f) => f(row))) Object.assign(row, patch);
          resolve({ error: null });
        },
      };
      return query;
    },
  });
  return { from, rows };
}

const row = (id, platform, handle, extra = {}) => ({
  id, name: "Healthguard", platform, handle, profile_url: handle,
  is_active: true, is_own: false, website_domain: "healthguard.lk", ...extra,
});
const IG = "https://www.instagram.com/healthguard";
const FB = "https://facebook.com/healthguard";
const entry = (overrides = {}) => ({
  name: "Healthguard", instagram_handle: IG, facebook_url: FB, tiktok_handle: "",
  youtube_url: "", website_domain: "healthguard.lk", active: 1, ...overrides,
});

test("a website with no links is one placeholder row", () => {
  const { records } = buildCompetitorRecords([entry({ instagram_handle: "", facebook_url: "" })]);
  assert.deepEqual(records.map((r) => [r.platform, r.handle, r.website_domain]), [["website", "healthguard.lk", "healthguard.lk"]]);
});

test("no links and no website writes nothing", () => {
  const { records } = buildCompetitorRecords([entry({ instagram_handle: "", facebook_url: "", website_domain: "" })]);
  assert.equal(records.length, 0);
});

test("own brands get no placeholder", () => {
  const { records } = buildCompetitorRecords([entry({ instagram_handle: "", facebook_url: "" })], { isOwn: true });
  assert.equal(records.length, 0);
});

test("a cleared link stays gone after a reload, and its row is kept", async () => {
  const db = fakeDb([row("a", "instagram", IG), row("b", "facebook", FB)]);
  await applyClearedFields(db, [entry({ facebook_url: "", cleared: ["facebook_url"] })]);
  assert.equal(db.rows.length, 2);
  assert.equal(db.rows[1].platform, "removed:facebook");
  assert.equal(db.rows[1].is_active, false);
  const [view] = buildBrandViews(db.rows);
  assert.equal(view.facebook_url, "");
  assert.equal(view.instagram_handle, IG);
  assert.equal(view.active, 1);
});

test("clearing every link leaves the website-only brand", async () => {
  const db = fakeDb([row("a", "instagram", IG), row("b", "facebook", FB), row("c", "website", "healthguard.lk", { profile_url: null })]);
  await applyClearedFields(db, [entry({ instagram_handle: "", facebook_url: "", cleared: ["instagram_handle", "facebook_url"] })]);
  const views = buildBrandViews(db.rows);
  assert.equal(views.length, 1);
  assert.equal(views[0].instagram_handle, "");
  assert.equal(views[0].facebook_url, "");
  assert.equal(views[0].website_domain, "healthguard.lk");
  assert.equal(views[0].active, 1);
});

test("a stale page that lacks a link, without saying it was cleared, removes nothing", async () => {
  const db = fakeDb([row("a", "instagram", IG), row("b", "facebook", FB)]);
  await applyClearedFields(db, [entry({ facebook_url: "" })]);
  assert.equal(db.rows[1].platform, "facebook");
  assert.equal(db.rows[1].is_active, true);
});

test("clearing everything including the website changes nothing", async () => {
  const db = fakeDb([row("a", "instagram", IG)]);
  await applyClearedFields(db, [entry({ instagram_handle: "", facebook_url: "", website_domain: "", cleared: ["instagram_handle", "website_domain"] })]);
  assert.deepEqual(db.rows, [row("a", "instagram", IG)]);
});

test("adding a link retires the website placeholder", async () => {
  const db = fakeDb([row("c", "website", "healthguard.lk"), row("a", "instagram", IG)]);
  await applyClearedFields(db, [entry({ facebook_url: "" })]);
  assert.equal(db.rows[0].platform, "removed:website");
  assert.equal(db.rows[1].platform, "instagram");
});

test("a cleared website stays cleared", async () => {
  const db = fakeDb([row("a", "instagram", IG)]);
  await applyClearedFields(db, [entry({ facebook_url: "", website_domain: "", cleared: ["website_domain"] })]);
  assert.equal(db.rows[0].website_domain, null);
});

test("the same link added back reuses its old row", async () => {
  const db = fakeDb([row("b", "removed:facebook", FB, { is_active: false })]);
  await restoreRemovedRows(db, [{ platform: "facebook", handle: FB }]);
  assert.equal(db.rows[0].platform, "facebook");
  assert.equal(db.rows[0].id, "b");
});

test("retired rows follow the brand switches", async () => {
  const db = fakeDb([row("a", "instagram", IG), row("b", "removed:facebook", FB, { is_active: false, show_ads: false })]);
  await applyClearedFields(db, [entry({ facebook_url: "", show_ads: true })]);
  assert.equal(db.rows[1].show_ads, true);
});

test("our brands: a cleared link stays gone, and its row is kept", async () => {
  const db = fakeDb([row("a", "instagram", IG, { is_own: true }), row("b", "facebook", FB, { is_own: true })]);
  await applyClearedFields(db, [entry({ facebook_url: "", cleared: ["facebook_url"] })], { isOwn: true });
  assert.equal(db.rows.length, 2);
  assert.equal(db.rows[1].platform, "removed:facebook");
  const [view] = buildBrandViews(db.rows, { isOwn: true });
  assert.equal(view.facebook_url, "");
  assert.equal(view.instagram_handle, IG);
});

test("our brands: a cleared website stays cleared", async () => {
  const db = fakeDb([row("a", "instagram", IG, { is_own: true })]);
  await applyClearedFields(db, [entry({ facebook_url: "", website_domain: "", cleared: ["website_domain"] })], { isOwn: true });
  assert.equal(db.rows[0].website_domain, null);
});

test("a clear in one block never touches a same-named brand in the other", async () => {
  const rows = () => [row("a", "facebook", FB), row("b", "facebook", `${FB}.ours`, { is_own: true })];
  const own = fakeDb(rows());
  await applyClearedFields(own, [entry({ facebook_url: "", cleared: ["facebook_url"] })], { isOwn: true });
  assert.deepEqual(own.rows.map((r) => r.platform), ["facebook", "removed:facebook"]);
  const tracked = fakeDb(rows());
  await applyClearedFields(tracked, [entry({ facebook_url: "", cleared: ["facebook_url"] })]);
  assert.deepEqual(tracked.rows.map((r) => r.platform), ["removed:facebook", "facebook"]);
});

test("our brands: the same link added back reuses its old row", async () => {
  const db = fakeDb([row("b", "removed:facebook", FB, { is_own: true, is_active: false })]);
  await restoreRemovedRows(db, [{ platform: "facebook", handle: FB }], { isOwn: true });
  assert.equal(db.rows[0].platform, "facebook");
});

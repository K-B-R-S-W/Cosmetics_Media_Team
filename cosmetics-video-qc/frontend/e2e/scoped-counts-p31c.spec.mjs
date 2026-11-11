/** P31c — status bar, range, badges and picker counts agree per scope on both tabs. */
import { test, expect } from "@playwright/test";

const POSTS = [
  { id: "p1", competitor: "Cosmetics.lk", platform: "instagram", url: "u1", date: "2026-11-10", contentType: "product", mediaType: "reel", isOwn: true },
  { id: "p2", competitor: "Cosmetics.lk", platform: "tiktok", url: "u2", date: "2026-11-09", contentType: "product", mediaType: "reel", isOwn: true },
  { id: "p3", competitor: "Janet", platform: "instagram", url: "u3", date: "2026-11-08", contentType: "trend", mediaType: "reel" },
  { id: "p4", competitor: "Spa Ceylon", platform: "instagram", url: "u4", date: "2026-11-07", contentType: "trend", mediaType: "reel" },
  { id: "p5", competitor: "Spa Ceylon", platform: "tiktok", url: "u5", date: "2026-11-06", contentType: "trend", mediaType: "reel" },
];
const ADS = [
  { id: "a1", competitor: "Cosmetics.lk", platform: "google", isOwn: true, headline: "Ours", adText: "Ours", isActive: true, preview: { kind: "none", posterUrl: null, imageUrls: [], videoUrls: [] }, details: { groups: [] } },
  { id: "a2", competitor: "Janet", platform: "meta", headline: "J1", adText: "J1", isActive: true, preview: { kind: "none", posterUrl: null, imageUrls: [], videoUrls: [] }, details: { groups: [] } },
  { id: "a3", competitor: "Janet", platform: "meta", headline: "J2", adText: "J2", isActive: true, preview: { kind: "none", posterUrl: null, imageUrls: [], videoUrls: [] }, details: { groups: [] } },
  { id: "a4", competitor: "Spa Ceylon", platform: "meta", headline: "S1", adText: "S1", isActive: true, preview: { kind: "none", posterUrl: null, imageUrls: [], videoUrls: [] }, details: { groups: [] } },
];

const inScope = (rows, scope) => (scope === "own" ? rows.filter((r) => r.isOwn === true) : rows.filter((r) => r.isOwn !== true));
const counts = (rows) => rows.reduce((out, row) => ({ ...out, [row.competitor]: (out[row.competitor] || 0) + 1 }), {});
const group = (rows, scope) => { const picked = scope === "all" ? rows : inScope(rows, scope); return { picked, counts: counts(picked) }; };

async function mount(page) {
  await page.route(/\/api\/competitors(\?.*)?$/, (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/ads")) return route.fallback();
    if (route.request().method() !== "GET") return route.fulfill({ status: 200, body: "{}" });
    const scope = url.searchParams.get("scope") || "all";
    const { picked, counts: byBrand } = group(POSTS, scope);
    if (url.searchParams.get("countsOnly") === "1" && url.searchParams.get("groupBy") === "competitor") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ countsOnly: true, scope, counts: byBrand, total: picked.length, ownBrands: ["Cosmetics.lk"] }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      status: "STANDBY", postsIngested: 999, platformCounts: { instagram: picked.length }, platformRows: {},
      youtube: { rows: 0, token: false, dataApiKey: false }, schedule: { text: "" }, scan: { results: [] },
      ownBrands: ["Cosmetics.lk"], scope, total: picked.length, offset: 0, limit: 50, sort: "newest", posts: picked,
    }) });
  });
  await page.route(/\/api\/competitors\/ads\?.*$/, (route) => {
    const url = new URL(route.request().url());
    const scope = url.searchParams.get("scope") || "all";
    const { picked, counts: byBrand } = group(ADS, scope);
    const onlyCounts = url.searchParams.get("countsOnly") === "1";
    if (onlyCounts && url.searchParams.get("groupBy") === "competitor") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ countsOnly: true, scope, counts: byBrand, total: picked.length, platforms: ["google", "meta"], ownBrands: ["Cosmetics.lk"] }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      countsOnly: onlyCounts, counts: { active: picked.length, inactive: 0, total: picked.length }, totalAds: picked.length,
      platforms: ["google", "meta"], statusAsOf: "2026-11-10T00:00:00Z", ownBrands: ["Cosmetics.lk"], scope, competitorCounts: [], ads: onlyCounts ? [] : picked,
    }) });
  });
  await page.goto("/competitors");
}

async function organicAgrees(page, scope, total) {
  await page.getByTestId(`brand-scope-${scope}`).click();
  await expect(page.getByTestId("tracked-count")).toHaveText(String(total));
  await expect(page.getByTestId("organic-count")).toHaveText(String(total));
  await expect(page.getByTestId("feed-range")).toContainText(`of ${total}`);
}

test("P31c organic and ads counts agree for Ours, Competitors and All", async ({ page }) => {
  await mount(page);
  await expect(page.getByTestId("organic-count")).toHaveText("5");
  await organicAgrees(page, "own", 2);
  await organicAgrees(page, "competitors", 3);
  await organicAgrees(page, "all", 5);

  await page.getByTestId("brand-scope-own").click();
  await page.getByRole("button", { name: /Competitors:/ }).click();
  await expect(page.getByRole("option", { name: /Cosmetics\.lk/ })).toContainText("2");
  await expect(page.getByRole("option", { name: /Janet/ })).toHaveCount(0);
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.screenshot({ path: "test-results/screens/p31c/organic-own-picker-1366x900.png", animations: "disabled" });
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: /Competitors:/ }).click();
  await page.screenshot({ path: "test-results/screens/p31c/organic-own-picker-390x844.png", animations: "disabled" });
  await page.keyboard.press("Escape");

  await page.getByTestId("tab-ads").click();
  await expect(page.getByTestId("ads-count")).toHaveText("1");
  await page.getByTestId("brand-scope-competitors").click();
  await expect(page.getByTestId("ads-count")).toHaveText("3");
  await page.getByTestId("brand-scope-all").click();
  await expect(page.getByTestId("ads-count")).toHaveText("4");
  await page.getByTestId("brand-scope-own").click();
  await page.getByRole("button", { name: /Competitors:/ }).click();
  await expect(page.getByRole("option", { name: /Cosmetics\.lk/ })).toContainText("1");
});

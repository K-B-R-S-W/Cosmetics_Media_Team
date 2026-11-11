/**
 * P24 — Competitors page loading: badges on mount, first Ads render, errors, race.
 */
import { test, expect } from "@playwright/test";

const POST = {
  id: "p-1", competitor: "Janet", platform: "instagram", url: "https://instagram.com/p/1",
  date: "2026-11-01", contentType: "product", productCategory: "skincare", mediaType: "reel",
  views: 1000, likes: 100, comments: 5, caption: "Post",
};

const ORGANIC = {
  status: "STANDBY", postsIngested: 1, lastSync: "2026-11-10T00:00:00Z",
  platformCounts: { instagram: 1, tiktok: 0, facebook: 0, youtube: 0 },
  platformRows: { instagram: 1, tiktok: 0, facebook: 0, youtube: 0 },
  youtube: { rows: 0, token: false, dataApiKey: false },
  schedule: { weekday: "sunday", hour: 3, text: "" },
  scan: { runId: null, status: null, results: [] },
  total: 1, offset: 0, limit: 50, sort: "newest", posts: [POST],
};

const ad = (competitor) => ({
  id: `ad-${competitor}`, competitor, platform: "meta", adText: `${competitor} ad`, adFormat: "image",
  isActive: true, startDate: "2026-11-01", endDate: null, preview: { kind: "none", posterUrl: null, imageUrls: [], videoUrls: [] },
  details: { groups: [] },
});

async function mount(page, { organicFail = false } = {}) {
  await page.route(/\/api\/competitors(\?.*)?$/, (route) => {
    if (route.request().method() !== "GET") return route.fulfill({ status: 200, body: "{}" });
    if (organicFail) {
      return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Posts unavailable" }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(ORGANIC) });
  });
  await page.route(/\/api\/competitors\/check.*$/, (route) => route.fulfill({ status: 200, body: "{}" }));
}

test.describe("P24 competitors loading", () => {
  test("the Ad Intelligence badge is counted before the tab is opened", async ({ page }) => {
    await mount(page);
    await page.route(/\/api\/competitors\/ads\?.*$/, (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("countsOnly") === "1") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ countsOnly: true, counts: { active: 2, inactive: 0, total: 2 }, totalAds: 2, platforms: ["meta"], statusAsOf: "2026-11-10T00:00:00Z", ads: [] }) });
      }
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ counts: { active: 2, inactive: 0, total: 2 }, totalAds: 2, platforms: ["meta"], statusAsOf: "2026-11-10T00:00:00Z", ads: [ad("Janet"), ad("Spa Ceylon")] }) });
    });
    await page.goto("/competitors");
    await expect(page.getByTestId("ads-count")).toHaveText("2");
    await expect(page.getByTestId("ads-loading")).toHaveCount(0);
  });

  test("the Ads tab renders on first open with platform=all", async ({ page }) => {
    await mount(page);
    await page.route(/\/api\/competitors\/ads\?.*$/, (route) => {
      const url = new URL(route.request().url());
      const platform = url.searchParams.get("platform") || "all";
      if (url.searchParams.get("countsOnly") === "1") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ countsOnly: true, counts: { active: 2, inactive: 0, total: 2 }, totalAds: 2, platforms: ["meta"], ads: [] }) });
      }
      const ads = platform === "meta" ? [ad("MetaOnly")] : [ad("AllBrandOne"), ad("AllBrandTwo")];
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ counts: { active: ads.length, inactive: 0, total: ads.length }, totalAds: ads.length, platforms: ["meta"], statusAsOf: "2026-11-10T00:00:00Z", ads }) });
    });
    await page.goto("/competitors");
    await page.getByTestId("tab-ads").click();
    await expect(page.getByTestId("ads-loading")).toHaveCount(0);
    await expect(page.getByText("AllBrandOne").first()).toBeVisible();
    await expect(page.getByText("AllBrandTwo").first()).toBeVisible();
  });

  test("a failed ads load shows Retry and recovers", async ({ page }) => {
    await mount(page);
    let fail = true;
    await page.route(/\/api\/competitors\/ads\?.*$/, (route) => {
      const url = new URL(route.request().url());
      if (url.searchParams.get("countsOnly") === "1") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ countsOnly: true, counts: { active: 0, inactive: 0, total: 0 }, totalAds: 0, platforms: [], ads: [] }) });
      }
      if (fail) {
        fail = false;
        return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Ads unavailable" }) });
      }
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ counts: { active: 1, inactive: 0, total: 1 }, totalAds: 1, platforms: ["meta"], statusAsOf: "2026-11-10T00:00:00Z", ads: [ad("Janet")] }) });
    });
    await page.goto("/competitors");
    await page.getByTestId("tab-ads").click();
    await expect(page.getByTestId("ads-error")).toContainText("Ads unavailable");
    await page.getByTestId("ads-retry").click();
    await expect(page.getByText("Janet").first()).toBeVisible();
    await expect(page.getByTestId("ads-error")).toHaveCount(0);
  });

  test("a stale all-platform response cannot overwrite the platform the user clicked", async ({ page }) => {
    await mount(page);
    await page.route(/\/api\/competitors\/ads\?.*$/, async (route) => {
      const url = new URL(route.request().url());
      const platform = url.searchParams.get("platform") || "all";
      if (url.searchParams.get("countsOnly") === "1") {
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ countsOnly: true, counts: { active: 2, inactive: 0, total: 2 }, totalAds: 2, platforms: ["meta"], ads: [] }) });
      }
      if (platform === "all") await new Promise((resolve) => setTimeout(resolve, 900));
      const ads = platform === "meta" ? [ad("MetaOnly")] : [ad("SlowAllBrand")];
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ counts: { active: ads.length, inactive: 0, total: ads.length }, totalAds: ads.length, platforms: ["meta"], statusAsOf: "2026-11-10T00:00:00Z", ads }) });
    });
    await page.goto("/competitors");
    await page.getByTestId("tab-ads").click();
    await page.getByRole("button", { name: "Meta (FB & IG)", exact: true }).click();
    await expect(page.getByText("MetaOnly").first()).toBeVisible();
    await page.waitForTimeout(1200); // let the slow all-platform response land
    await expect(page.getByText("MetaOnly").first()).toBeVisible();
    await expect(page.getByText("SlowAllBrand")).toHaveCount(0);
  });

  test("a failed organic load shows a retry instead of an empty feed", async ({ page }) => {
    await mount(page, { organicFail: true });
    await page.route(/\/api\/competitors\/ads\?.*$/, (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ countsOnly: true, counts: { active: 0, inactive: 0, total: 0 }, totalAds: 0, platforms: [], ads: [] }) }));
    await page.goto("/competitors");
    await expect(page.getByTestId("organic-error")).toContainText("Posts unavailable");
    await expect(page.getByTestId("organic-retry")).toBeVisible();
  });
});

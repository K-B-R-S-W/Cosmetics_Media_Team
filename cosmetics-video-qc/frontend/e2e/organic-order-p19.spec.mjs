/**
 * P19 — organic feed ordering, paging and sorting.
 *
 * The fake API applies the SAME lib/postOrdering rules as the real route, so the browser
 * receives an already-ordered page (it never sorts). The fixture deliberately mixes dates
 * across brands and platforms, and includes two undated posts.
 */
import { test, expect } from "@playwright/test";
import {
  filterByContentType,
  normalizeLimit,
  normalizeOffset,
  normalizeSort,
  paginatePosts,
  sortPosts,
} from "../src/lib/postOrdering.js";

const BRANDS = ["Spa Ceylon", "Janet", "Blushme"];
const PLATFORMS = ["instagram", "tiktok", "facebook", "youtube"];

function makePosts() {
  const posts = [];
  const start = Date.parse("2026-11-09T10:00:00Z");
  for (let index = 0; index < 58; index += 1) {
    const brand = BRANDS[index % BRANDS.length];
    const platform = PLATFORMS[index % PLATFORMS.length];
    posts.push({
      id: `p-${String(index).padStart(2, "0")}`,
      competitor: brand,
      platform,
      url: `https://example.com/${index}`,
      date: new Date(start - index * 36 * 60 * 60 * 1000).toISOString(),
      contentType: index % 7 === 0 ? null : "product",
      productCategory: index % 7 === 0 ? null : "skincare",
      mediaType: "reel",
      thumbnailUrl: null,
      previewCacheUrl: null,
      views: 1000 - index * 5,
      likes: 900 - index * 5,
      comments: 20,
      caption: `Post ${index} · ${brand}`,
      hashtags: ["skincare"],
    });
  }
  posts.push({ ...posts[0], id: "p-unknown-1", date: null, caption: "Date unknown one" });
  posts.push({ ...posts[1], id: "p-unknown-2", date: null, caption: "Date unknown two" });
  return posts;
}

const POSTS = makePosts();
const PLATFORM_COUNTS = Object.fromEntries(PLATFORMS.map((platform) => [
  platform,
  POSTS.filter((post) => post.platform === platform).length,
]));

const BASE = {
  status: "STANDBY",
  lastRun: "2026-11-10T18:00:00Z",
  lastSync: "2026-11-10T18:00:00Z",
  postsIngested: POSTS.length,
  platformCounts: PLATFORM_COUNTS,
  platformRows: { instagram: 3, tiktok: 3, facebook: 3, youtube: 3 },
  youtube: { rows: 3, token: true, dataApiKey: true },
  schedule: { weekday: "sunday", hour: 3, text: "Scheduled weekly: Sundays 03:00" },
  scan: { runId: null, status: null, results: [] },
};

async function mockFeed(page) {
  await page.route("**/e2e-assets/**", (route) => route.abort());
  await page.route(/\/api\/competitors(\?.*)?$/, (route) => {
    const url = new URL(route.request().url());
    const platform = (url.searchParams.get("platform") || "all").toLowerCase();
    const sort = normalizeSort(url.searchParams.get("sort"));
    const limit = normalizeLimit(url.searchParams.get("limit"));
    const offset = normalizeOffset(url.searchParams.get("offset"));
    const type = (url.searchParams.get("contentType") || "all").toLowerCase();
    let rows = platform === "all"
      ? POSTS
      : POSTS.filter((post) => post.platform === platform);
    rows = filterByContentType(
      rows.map((post) => ({ ...post, content_type: post.contentType })),
      type,
    );
    const pageData = paginatePosts(sortPosts(rows, sort), { offset, limit });
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ...BASE,
        total: pageData.total,
        offset: pageData.offset,
        limit: pageData.limit,
        sort,
        posts: pageData.rows,
      }),
    });
  });
  await page.route(/\/api\/competitors\/(check|ads|reports).*$/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({}) }));
}

const datesOf = async (locator) => locator.evaluateAll((nodes) =>
  nodes.map((node) => node.getAttribute("data-post-date")).filter(Boolean).map((value) => Date.parse(value)));

function expectNonIncreasing(dates, label) {
  for (let index = 1; index < dates.length; index += 1) {
    expect(dates[index], `${label}: ${new Date(dates[index]).toISOString()} after ${new Date(dates[index - 1]).toISOString()}`)
      .toBeLessThanOrEqual(dates[index - 1]);
  }
}

async function shotAt(page, name, viewports) {
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await page.screenshot({ path: `test-results/screens/p19/${name}-${viewport.width}x${viewport.height}.png`, animations: "disabled" });
  }
}

test.describe("P19 organic ordering", () => {
  test("every platform tab and every rail is newest first", async ({ page }) => {
    await mockFeed(page);
    await page.goto("/competitors");
    await expect(page.getByTestId("organic-card").first()).toBeVisible();

    for (const platform of ["all", "instagram", "tiktok", "youtube", "facebook"]) {
      const button = platform === "all"
        ? page.getByRole("button", { name: /^All Platforms/i })
        : page.getByRole("button", { name: new RegExp(`^${platform}\\b`, "i") });
      await button.click();
      await expect(page.getByTestId("feed-range")).toContainText("of");
      const rails = page.getByTestId("organic-rail");
      const railCount = await rails.count();
      expect(railCount).toBeGreaterThan(0);
      const railLatest = [];
      for (let index = 0; index < railCount; index += 1) {
        const cards = rails.nth(index).getByTestId("organic-card");
        const dates = await datesOf(cards);
        expectNonIncreasing(dates, `${platform} rail ${index}`);
        railLatest.push(dates.length ? dates[0] : null);
      }
      const known = railLatest.filter((value) => value !== null);
      for (let index = 1; index < known.length; index += 1) {
        expect(known[index]).toBeLessThanOrEqual(known[index - 1]);
      }
    }
  });

  test("page 1 -> page 2 never repeats or skips and stays in date order", async ({ page }) => {
    await mockFeed(page);
    await page.goto("/competitors");
    await expect(page.getByTestId("feed-range")).toHaveText("Showing 1-50 of 60");
    await expect(page.getByTestId("feed-sort")).toHaveValue("newest");
    await expect(page.getByTestId("feed-page-size")).toHaveValue("50");

    await page.getByTestId("feed-page-size").selectOption("25");
    await expect(page.getByTestId("feed-range")).toHaveText("Showing 1-25 of 60");

    const page1 = await page.getByTestId("organic-card").evaluateAll((nodes) => nodes.map((node) => ({
      id: node.getAttribute("data-organic-post-id"),
      date: node.getAttribute("data-post-date"),
    })));
    await page.getByTestId("feed-next").click();
    await expect(page.getByTestId("feed-range")).toHaveText("Showing 26-50 of 60");
    const page2 = await page.getByTestId("organic-card").evaluateAll((nodes) => nodes.map((node) => ({
      id: node.getAttribute("data-organic-post-id"),
      date: node.getAttribute("data-post-date"),
    })));

    const ids1 = new Set(page1.map((post) => post.id));
    const ids2 = new Set(page2.map((post) => post.id));
    expect([...ids2].filter((id) => ids1.has(id))).toEqual([]);
    expect(ids1.size + ids2.size).toBe(50);

    const dates1 = page1.map((post) => Date.parse(post.date)).filter(Number.isFinite);
    const dates2 = page2.map((post) => Date.parse(post.date)).filter(Number.isFinite);
    expect(Math.min(...dates1)).toBeGreaterThanOrEqual(Math.max(...dates2));

    await page.getByTestId("feed-prev").click();
    await expect(page.getByTestId("feed-range")).toHaveText("Showing 1-25 of 60");
  });

  test("sort and page size reset to page 1 and reorder the server result", async ({ page }) => {
    await mockFeed(page);
    await page.goto("/competitors");
    await expect(page.getByTestId("feed-range")).toHaveText("Showing 1-50 of 60");
    const newestFirst = await page.getByTestId("organic-card").first().getAttribute("data-organic-post-id");

    await page.getByTestId("feed-next").click();
    await expect(page.getByTestId("feed-range")).toHaveText("Showing 51-60 of 60");

    await page.getByTestId("feed-sort").selectOption("oldest");
    await expect(page.getByTestId("feed-range")).toHaveText("Showing 1-50 of 60");
    const oldestId = await page.getByTestId("organic-card").first().getAttribute("data-organic-post-id");
    expect(oldestId).not.toBe(newestFirst);

    await page.getByTestId("feed-sort").selectOption("likes");
    await expect(page.getByTestId("feed-sort")).toHaveValue("likes");

    await shotAt(page, "organic-order", [
      { width: 1366, height: 900 },
      { width: 1918, height: 1080 },
      { width: 390, height: 844 },
    ]);
  });
});

/**
 * Layout guards for two Dashboard blocks: no big empty gap inside the two Competitor store
 * intelligence cards (they share one height), and an aligned Forecast Calibration empty state.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";

const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

const brandNames = ["cetaphil", "larocheposay", "garnier", "palmers", "theordinary", "jovees", "neutrogena", "tresemme", "medicube", "nivea", "loreal", "cerave"];
const brands = brandNames.map((brand, index) => ({
  brand, our_rank: 1, stores_carrying: 4 + (index % 8), our_products: 80 - index * 3,
  stores: [
    { store: "cosmetics.lk", in_stock: 30, out_of_stock: 5, total: 35, partial_scan: false, is_ours: true },
    { store: "watsans.lk", in_stock: 20, out_of_stock: 2, total: 22, partial_scan: false, is_ours: false },
  ],
}));
const storeNames = ["glowskinlk.com", "kikibeauty.lk", "realcosmetics.lk", "blushme.lk", "orionxoxo.lk", "runrabbit.lk", "watsans.lk", "essentials.lk", "libertystore.lk", "angelsbeauty.lk", "beautyharbour.lk"];
const storeGaps = storeNames.map((store, index) => ({ store, median_gap_pct: index === 10 ? 0.6 : -30 + index * 2.6, samples: 60, partial_scan: false }));

const dashboard = {
  videosAnalyzed: 57, mustFixRate: "41.9%", avgQcScore: "14%", calibrationMape: "--", linkedCount: 0, checkpointCount: 0,
  presenters: [], leaderboard: { rows: [], total: 0, accounts: 0, metric: "followers" }, asOf: "2026-12-10T00:00:00Z", recentReports: [],
};

for (const viewport of [{ width: 1440, height: 900 }, { width: 820, height: 1000 }, { width: 390, height: 844 }]) {
  test(`no dead space in the store cards and an aligned calibration block at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await installApiMocks(page);
    await page.route("**/api/product-intel/dashboard", (route) => route.fulfill(json({
      available: true, as_of: "12 Dec 2026, 10:00", brands, store_gaps: storeGaps, store_gaps_hidden: 1,
    })));
    await page.route(/\/api\/dashboard\/growth(\?.*)?$/, (route) => route.fulfill(json({ windows: { "7": [], "30": [] }, postsWithHistory: 0 })));
    await page.route(/\/api\/dashboard(\?.*)?$/, (route) => route.fulfill(json(dashboard)));
    await page.goto("/");

    // ---- Forecast Calibration empty state ----
    const empty = page.getByTestId("calibration-empty");
    await empty.scrollIntoViewIfNeeded();
    await expect(empty).toBeVisible();
    const calibration = await empty.evaluate((node) => {
      const box = node.getBoundingClientRect();
      const inside = (el) => {
        const r = el.getBoundingClientRect();
        return r.left >= box.left - 1 && r.right <= box.right + 1;
      };
      const items = [...node.querySelectorAll("li")].map((li) => li.getBoundingClientRect());
      const cta = node.querySelector('[data-testid="calibration-link-cta"]');
      return {
        allInside: [...node.querySelectorAll("*")].every(inside),
        tilesSameRow: new Set(items.map((r) => Math.round(r.top))).size === 1,
        tilesSameHeight: new Set(items.map((r) => Math.round(r.height))).size === 1,
        ctaInside: inside(cta),
        pageScrolls: document.documentElement.scrollWidth > window.innerWidth + 2,
      };
    });
    expect(calibration.allInside, "nothing in the calibration block spills out of it").toBe(true);
    expect(calibration.tilesSameRow, "the three counters sit on one row").toBe(true);
    expect(calibration.tilesSameHeight, "the three counters are the same height").toBe(true);
    expect(calibration.ctaInside).toBe(true);
    expect(calibration.pageScrolls, "no sideways scroll").toBe(false);
    await empty.screenshot({ path: `test-results/screens/layout-gaps/calibration-${viewport.width}.png`, animations: "disabled" });

    // ---- Competitor store intelligence ----
    const section = page.getByTestId("pi-dashboard-section");
    await section.scrollIntoViewIfNeeded();
    await expect(page.getByTestId("pi-brand-list")).toBeVisible({ timeout: 20000 });
    // Let the lazily loaded section settle.
    await page.waitForTimeout(300);
    const gaps = await section.evaluate((node) => {
      const measure = (listTestId) => {
        const list = node.querySelector(`[data-testid="${listTestId}"]`);
        const card = list.closest(".glass-panel");
        const footer = card.querySelector("a:last-of-type");
        const listBottom = Math.max(...[...list.querySelectorAll("*")].map((el) => el.getBoundingClientRect().bottom));
        return Math.round(footer.getBoundingClientRect().top - listBottom);
      };
      return { brand: measure("pi-brand-list"), price: measure("pi-gap-list") };
    });
    // The footer link may sit ~12px (card gap) plus padding below the last content; anything
    // near 100px is the dead block the owner reported.
    expect(gaps.brand, `empty space under the brand list (${gaps.brand}px)`).toBeLessThan(48);
    expect(gaps.price, `empty space under the price list (${gaps.price}px)`).toBeLessThan(48);
    await section.screenshot({ path: `test-results/screens/layout-gaps/store-intel-${viewport.width}.png`, animations: "disabled" });
  });
}

// The talent leaderboard lists every ranked account in its own scrolling list: no Show all
// button for a normal board, and no empty block under the last row.
import { P15_MANY_DASHBOARD_RESPONSE } from "./support/fixtures.mjs";

for (const viewport of [{ width: 1440, height: 900 }, { width: 820, height: 1000 }, { width: 390, height: 844 }]) {
  test(`leaderboard lists all 17 accounts with no Show all button at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await installApiMocks(page);
    await page.route(/\/api\/dashboard\/growth(\?.*)?$/, (route) => route.fulfill(json({ windows: {}, postsWithHistory: 0 })));
    await page.route(/\/api\/dashboard(\?.*)?$/, (route) => route.fulfill(json(P15_MANY_DASHBOARD_RESPONSE)));
    await page.goto("/");
    await expect(page.getByTestId("leaderboard-row").first()).toBeVisible();
    await expect(page.getByTestId("leaderboard-row")).toHaveCount(17);
    await expect(page.getByTestId("leaderboard-show-all")).toHaveCount(0);

    const list = page.getByTestId("leaderboard-rows");
    const geometry = await list.evaluate((node) => ({
      sideways: node.scrollWidth > node.clientWidth + 2,
      pageSideways: document.documentElement.scrollWidth > window.innerWidth + 2,
    }));
    expect(geometry.sideways, "no sideways scroll inside the list").toBe(false);
    expect(geometry.pageSideways, "no sideways page scroll").toBe(false);

    // The last account is reachable by scrolling the list, and sits at the very bottom of it
    // (no dead block under it).
    await list.evaluate((node) => { node.scrollTop = node.scrollHeight; });
    const tail = await list.evaluate((node) => {
      const rows = node.querySelectorAll('[data-testid="leaderboard-row"]');
      const last = rows[rows.length - 1].getBoundingClientRect();
      const box = node.getBoundingClientRect();
      return { below: Math.round(box.bottom - last.bottom), clipped: last.bottom > box.bottom + 1 };
    });
    expect(tail.clipped, "the last row is fully reachable inside the list").toBe(false);
    expect(tail.below, `space under the last row (${tail.below}px)`).toBeLessThan(24);
    await page.getByTestId("leaderboard-card").screenshot({ path: `test-results/screens/layout-gaps/leaderboard-${viewport.width}.png`, animations: "disabled" });
  });
}

// The right-hand card (Forecast + Post Growth) can be much taller than 17 rows. The spare
// height must be shared between the rows, not left as an empty block under the last one.
test("leaderboard has no dead block under the last row next to a tall Post Growth card", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await installApiMocks(page);
  const movers = Array.from({ length: 10 }, (_, index) => ({
    postId: `m${index}`, competitor: `Brand ${index}`, platform: "tiktok", from: 100, to: 160, absolute: 60, percent: 60,
    fromAt: "2026-12-01T00:00:00Z", toAt: "2026-12-08T00:00:00Z", sparkline: [100, 130, 160], watched: false,
    checkpoints: { "24h": null, "72h": null, "7d": 160, "30d": null },
  }));
  await page.route(/\/api\/dashboard\/growth(\?.*)?$/, (route) => route.fulfill(json({
    windows: { "7": movers, "30": movers }, postsWithHistory: 300, totalWithHistory: 344, capped: true, watchedCount: 2, hiddenCount: 0,
    awaitingTracked: [
      { postId: "w1", competitor: "angel beauty", platform: "instagram", caption: "Stock up", liveThumbnailUrl: null },
      { postId: "w2", competitor: "angel beauty", platform: "instagram", caption: "Top 5", liveThumbnailUrl: null },
    ],
  })));
  await page.route(/\/api\/dashboard(\?.*)?$/, (route) => route.fulfill(json(P15_MANY_DASHBOARD_RESPONSE)));
  await page.goto("/");
  await expect(page.getByTestId("leaderboard-row")).toHaveCount(17);
  const list = page.getByTestId("leaderboard-rows");
  await list.scrollIntoViewIfNeeded();
  const geometry = await list.evaluate((node) => {
    const rows = node.querySelectorAll('[data-testid="leaderboard-row-wrap"]');
    const last = rows[rows.length - 1].getBoundingClientRect();
    const box = node.getBoundingClientRect();
    const heights = [...rows].map((row) => Math.round(row.getBoundingClientRect().height));
    return { tail: Math.round(box.bottom - last.bottom), maxRow: Math.max(...heights), scrolls: node.scrollHeight > node.clientHeight + 1 };
  });
  expect(geometry.maxRow, "rows grow only up to their cap").toBeLessThanOrEqual(80);
  if (!geometry.scrolls) expect(geometry.tail, `dead space under the last row (${geometry.tail}px)`).toBeLessThan(80);
  await page.getByTestId("leaderboard-card").screenshot({ path: "test-results/screens/layout-gaps/leaderboard-tall-neighbour.png", animations: "disabled" });
});

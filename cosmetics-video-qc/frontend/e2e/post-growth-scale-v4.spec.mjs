/**
 * V4 G4 — Post Growth lines share one log-compressed growth axis.
 *
 * Four mocked movers: +0.3%, +23%, x4 and x131. The lines must no longer all draw the
 * same diagonal: the +0.3% line stays near the baseline, the x131 line ends at the top,
 * and the intermediate movers sit between them. Screenshots at the three rule sizes.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { P13_DASHBOARD_RESPONSE } from "./support/fixtures.mjs";
import { shot } from "./support/shots.mjs";

const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

const mover = (postId, competitor, from, to) => ({
  postId,
  competitor,
  platform: "instagram",
  thumbnailUrl: null,
  postUrl: `https://www.instagram.com/p/${postId}`,
  metric: "likes",
  from,
  to,
  absolute: to - from,
  percent: ((to - from) / from) * 100,
  fromAt: "2026-10-01T00:00:00Z",
  toAt: "2026-11-01T00:00:00Z",
  sparkline: [from, to],
  checkpoints: { "24h": null, "72h": null, "7d": null, "30d": null },
});

const MOVERS = [
  mover("tiny", "Tiny Growth", 1000, 1003),       // +0.3%
  mover("small", "Small Growth", 1000, 1230),     // +23%
  mover("quad", "Quad Growth", 1000, 4000),       // x4
  mover("extreme", "Extreme Growth", 1000, 131000), // x131
];

const GROWTH = {
  metric: "likes",
  windows: { 7: MOVERS, 30: MOVERS },
  postsWithHistory: MOVERS.length,
  measuredSince: "2026-10-01T00:00:00Z",
  updatedAt: "2026-11-10T00:00:00Z",
};

async function openGrowth(page) {
  await installApiMocks(page);
  // Registered after installApiMocks because Playwright uses the LAST matching handler.
  await page.route(/\/api\/dashboard\/growth(\?.*)?$/, (route) => route.fulfill(json(GROWTH)));
  await page.route(/\/api\/dashboard(\?.*)?$/, (route) => route.fulfill(json(P13_DASHBOARD_RESPONSE)));
  await page.route(/\/api\/competitors\/posts\/refresh(\?.*)?$/, (route) =>
    route.fulfill(json({ maxItems: 30, maxUsd: 0.25 })));
  await page.goto("/");
  await expect(page.getByTestId("growth-tracker")).toBeVisible();
  await expect(page.getByTestId("growth-row")).toHaveCount(4);
}

const rowFor = (page, name) => page.getByTestId("growth-row").filter({ hasText: name });

test.describe("V4 Post Growth shared scale", () => {
  test("the four movers draw different end heights on one axis", async ({ page }) => {
    const errors = watchErrors(page);
    await openGrowth(page);

    await expect(page.getByTestId("sparkline")).toHaveCount(4);
    const cy = async (name) => Number(await rowFor(page, name).locator("circle").getAttribute("cy"));
    const tiny = await cy("Tiny Growth");
    const small = await cy("Small Growth");
    const quad = await cy("Quad Growth");
    const extreme = await cy("Extreme Growth");

    expect(tiny).toBeGreaterThan(small);
    expect(small).toBeGreaterThan(quad);
    expect(quad).toBeGreaterThan(extreme);
    expect(extreme).toBe(3);
    expect(tiny).toBeGreaterThan(extreme + 5);

    await assertNoErrors(errors, "the shared-scale Post Growth lines");
  });

  test("screenshots at 1440x900, 1024x768 and 390x844", async ({ page }) => {
    for (const viewport of [
      { width: 1440, height: 900 },
      { width: 1024, height: 768 },
      { width: 390, height: 844 },
    ]) {
      await page.setViewportSize(viewport);
      await openGrowth(page);
      await expect(page.getByTestId("growth-row").first()).toBeVisible();
      await page.getByTestId("growth-tracker").scrollIntoViewIfNeeded();
      await page.waitForTimeout(100);
      await shot(page, "v4-g4", "post-growth-scale");
    }
  });
});

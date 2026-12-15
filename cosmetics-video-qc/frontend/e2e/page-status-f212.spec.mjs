/**
 * RUN 15 / F2-12: every main page has one page-level live region, and polling is silent.
 *
 * The pages only had conditional `role="alert"` / `role="status"` nodes, so a
 * screen-reader user got no "ready / running / saved / failed" cue at all. Each page now
 * carries ONE visually hidden `role="status" aria-live="polite"` line, derived from
 * state the page already tracks.
 *
 * The second half is the important half: the analyzer polls every 5 s, competitors every
 * 4 s and the dashboard every 8 s. A live region fed by polled data would narrate every
 * refresh, which is worse than silence.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const HEALTH = { status: "ok", worker: "online", heartbeatFreshness: "fresh" };

async function mount(page, path) {
  await installApiMocks(page);
  await page.route(/\/api\/health\/detail(\?.*)?$/, (r) => r.fulfill(json(HEALTH)));
  await page.route(/\/api\/health(\?.*)?$/, (r) => r.fulfill(json(HEALTH)));
  await page.route(/\/api\/dashboard(\?.*)?$/, (r) => r.fulfill(json({
    videosAnalyzed: 0, mustFixRate: "0.0%", avgQcScore: "--", calibrationMape: "--",
    presenters: [], leaderboard: { rows: [], total: 0, accounts: 0, metric: "followers" },
    asOf: null, recentReports: [],
  })));
  await page.route(/\/api\/analyze\/active(\?.*)?$/, (r) => r.fulfill(json({ jobs: [] })));
  await page.route(/\/api\/analyze\/history(\?.*)?$/, (r) => r.fulfill(json({ jobs: [], nextCursor: null })));
  await page.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (r) => r.fulfill(json({ state: "off" })));
  await page.route(/\/api\/settings\/keys(\?.*)?$/, (r) => r.fulfill(json({ keys: {}, configured: {} })));
  await page.route(/\/api\/settings\/costs(\?.*)?$/, (r) => r.fulfill(json({ today: 0, month: 0, budget: 5, blocked: false, videos: [] })));
  await page.route(/\/api\/settings\/competitors(\?.*)?$/, (r) => r.fulfill(json({ competitors: [], ownBrands: [] })));
  await page.route(/\/api\/settings(\?.*)?$/, (r) => r.fulfill(json({})));
  await page.goto(path);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
}

const PAGES = [
  { name: "dashboard", path: "/", intervalMs: 8_000 },
  { name: "analyzer", path: "/analyzer", intervalMs: 5_000 },
  { name: "competitors", path: "/competitors", intervalMs: 4_000 },
  { name: "settings", path: "/settings", intervalMs: 0 },
];

for (const target of PAGES) {
  test(`${target.name}: exactly one page status region`, async ({ page }) => {
    await mount(page, target.path);

    const region = page.getByTestId("page-status");
    await expect(region).toHaveCount(1);
    await expect(region).toHaveAttribute("role", "status");
    await expect(region).toHaveAttribute("aria-live", "polite");
    await expect(region).not.toBeEmpty();

    // It must be the only status region on a healthy page.
    // Result cards (scan / check outcome) are their own deliberate live regions.
    await expect(
      page.locator('[role="status"]:visible:not([data-testid="scan-summary"]):not([data-testid="check-message"])'),
    ).toHaveCount(1);
  });

  test(`${target.name}: polling does not change the announcement`, async ({ page }) => {
    await mount(page, target.path);
    const region = page.getByTestId("page-status");
    // Non-empty, so a missing region cannot pass this test vacuously.
    await expect(region).not.toBeEmpty();

    // Wait for the page to finish its FIRST load before snapshotting: under suite load
    // the initial fetch can still be in flight when the heading appears, and
    // "Loading dashboard" -> "Dashboard ready" is a legitimate transition, not a poll.
    let before = await region.innerText();
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await page.waitForTimeout(300);
      const current = await region.innerText();
      if (current === before && current.trim().length > 0) break;
      before = current;
    }
    expect(before.trim().length).toBeGreaterThan(0);

    // Past at least two of this page's poll intervals.
    await page.waitForTimeout(Math.max(2_500, target.intervalMs * 2 + 500));
    const after = await region.innerText();

    expect(after).toBe(before);
  });
}

/**
 * Social KPI redesign + YouTube subscriber-drop signal.
 * The KPI endpoint is mocked; the page must show the drop alert, badge, sparkline and the
 * summary tile, stay quiet when nothing fell, and never overflow at 1440 / 820 / 390.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { shot } from "./support/shots.mjs";

const accounts = [{ id: "c1", name: "Cosmetics.lk", platform: "youtube" }];
const cadence = { posts: 4, perWeek: 1, targetPerWeek: 5, minimumPerWeek: 4, onTarget: false, mix: { reel: 2, carousel: 0, photo: 0, other: 2 } };

const ytRow = (drop) => ({
  account: "Cosmetics.lk", isOwn: true, platform: "youtube", platformLabel: "YouTube", metric: "subscribers",
  series: [{ month: "2026-11", value: 51000, change: null, percent: null }, { month: "2026-12", value: 50500, change: -500, percent: -0.0098 }],
  monthEnd: { month: "2026-12", value: 50500, change: -500 }, monthEndValue: 50500, change: -500, changePercent: -0.0098,
  label: "Scraped (public)", lastSnapshotAt: "2026-12-11T20:00:00Z", hasSnapshotThisMonth: true,
  imported: [], target: { target: null, achieved: null, gap: null }, cadence, boostCandidates: [], drop,
});

const droppingSignal = {
  readings: 6, latest: { value: 50500, capturedAt: "2026-12-11T20:00:00Z" }, previous: { value: 51000, capturedAt: "2026-12-10T20:00:00Z" },
  change: -500, percent: -0.0098, weekChange: -900, weekPercent: -0.0175, dropped: true, weekDropped: true, severity: "minor", stale: false,
  spark: [51400, 51300, 51200, 51100, 51000, 50500],
};
const growingSignal = { ...droppingSignal, change: 300, percent: 0.006, weekChange: 800, weekPercent: 0.016, dropped: false, weekDropped: false, severity: "none", spark: [50000, 50200, 50500, 50800] };

const response = (rows) => ({
  month: "2026-12", months: ["2026-10", "2026-11", "2026-12"], previousMonth: "2026-11",
  targetPerWeek: 5, rows, compareRows: rows, ownAccounts: 1, importCount: 0, generatedAt: "2026-12-12T00:00:00Z",
});

async function open(page, body, status = 200) {
  await installApiMocks(page, { competitors: accounts });
  await page.route(/\/api\/competitors\/kpi\?.*$/, (route) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) }));
  await page.goto("/competitors");
  await page.getByTestId("tab-social-kpi").click();
  await expect(page.getByTestId("social-kpi")).toBeVisible();
}

const VIEWPORTS = [{ width: 1440, height: 900 }, { width: 820, height: 1000 }, { width: 390, height: 844 }];

async function noOverflow(page, label) {
  const o = await page.evaluate(() => ({ s: document.documentElement.scrollWidth, c: document.documentElement.clientWidth }));
  expect(o.s, `${label} overflows`).toBeLessThanOrEqual(o.c + 1);
}

test.describe("Social KPI YouTube drop signal", () => {
  test("a falling channel shows the alert, badge, sparkline and the drops tile", async ({ page }) => {
    const errors = watchErrors(page);
    await open(page, response([ytRow(droppingSignal)]));
    await expect(page.getByTestId("kpi-drop-alert")).toContainText("Cosmetics.lk");
    await expect(page.getByTestId("kpi-drop-item")).toContainText("-500");
    await expect(page.getByTestId("kpi-drop-badge")).toBeVisible();
    await expect(page.getByTestId("kpi-yt-trend").getByTestId("sparkline")).toBeVisible();
    await expect(page.getByTestId("kpi-tile-drops")).toContainText("1");
    await expect(page.getByTestId("kpi-month-end").first()).toHaveText("50.5K");
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize(viewport);
      await noOverflow(page, `drop ${viewport.width}`);
      await shot(page, "youtube-drop", "dropping");
      await page.getByTestId("kpi-table").scrollIntoViewIfNeeded();
      await page.getByTestId("kpi-yt-trend").scrollIntoViewIfNeeded();
      await shot(page, "youtube-drop", "dropping-table");
    }
    await assertNoErrors(errors, "the YouTube drop state");
  });

  test("a growing channel shows no alert and a green growth badge", async ({ page }) => {
    const errors = watchErrors(page);
    await open(page, response([ytRow(growingSignal)]));
    await expect(page.getByTestId("kpi-drop-alert")).toHaveCount(0);
    await expect(page.getByTestId("kpi-growth-badge")).toBeVisible();
    await expect(page.getByTestId("kpi-tile-drops")).toContainText("none falling");
    await shot(page, "youtube-drop", "growing");
    await assertNoErrors(errors, "the YouTube growth state");
  });

  test("a stale reading is flagged and the empty and error states render", async ({ page }) => {
    const errors = watchErrors(page);
    await open(page, response([ytRow({ ...growingSignal, stale: true })]));
    await expect(page.getByTestId("kpi-yt-stale")).toBeVisible();
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await assertNoErrors(errors, "the stale state");

    const emptyErrors = watchErrors(page);
    await open(page, { ...response([]), ownAccounts: 1 });
    await expect(page.getByTestId("kpi-empty")).toBeVisible();
    await shot(page, "youtube-drop", "empty");
    await assertNoErrors(emptyErrors, "the empty state");
  });

  test("an API failure shows the error with a working Retry", async ({ page }) => {
    await installApiMocks(page, { competitors: accounts });
    let failing = true;
    await page.route(/\/api\/competitors\/kpi\?.*$/, (route) => {
      if (failing) return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Missing Supabase server credentials" }) });
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(response([ytRow(growingSignal)])) });
    });
    await page.goto("/competitors");
    await page.getByTestId("tab-social-kpi").click();
    await expect(page.getByTestId("kpi-error-message")).toContainText("Missing Supabase server credentials");
    await shot(page, "youtube-drop", "error");
    failing = false;
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByTestId("kpi-row").first()).toBeVisible();
  });
});

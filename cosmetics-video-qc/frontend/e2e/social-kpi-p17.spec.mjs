/**
 * P17 — Social KPI admin key and own-brand accounts.
 *
 * Proves: reading needs no key; a target cannot be edited without one (a clear hint, and
 * no raw 403 request); unlocking with the key sends x-admin-key and the target saves; the
 * empty state points at Settings > Our brands; and the required screenshots exist.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { shot } from "./support/shots.mjs";

const KEY = "test-admin-key";

const baseRow = {
  account: "Cosmetics.lk", isOwn: true, platform: "instagram", platformLabel: "Instagram", metric: "followers",
  series: [
    { month: "2026-09", value: 1000, change: null, percent: null },
    { month: "2026-10", value: 1200, change: 200, percent: 0.2 },
    { month: "2026-11", value: 1400, change: 200, percent: 0.1667 },
  ],
  monthEnd: { month: "2026-11", value: 1400, change: 200 },
  monthEndValue: 1400, change: 200, changePercent: 0.1667, label: "Scraped (public)",
  imported: [], target: { target: 1500, achieved: 1400 / 1500, gap: -100 },
  cadence: { posts: 9, perWeek: 2.1, targetPerWeek: 5, minimumPerWeek: 4, onTarget: false, mix: { reel: 5, carousel: 2, photo: 2, other: 0 } },
  boostCandidates: [],
};

const kpiResponse = (rows, ownAccounts = 1) => ({
  month: "2026-11", months: ["2026-09", "2026-10", "2026-11"], previousMonth: "2026-10",
  targetPerWeek: 5, rows, ownAccounts, importCount: 0, generatedAt: "2026-11-10T00:00:00Z",
});

async function openKpi(page, { rows = [baseRow], ownAccounts = 1 } = {}) {
  await installApiMocks(page, { competitors: [{ id: "c1", name: "Cosmetics.lk", platform: "instagram" }] });
  let current = kpiResponse(rows, ownAccounts);
  await page.route(/\/api\/competitors\/kpi\?.*$/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(current) }));
  await page.goto("/competitors");
  await page.getByTestId("tab-social-kpi").click();
  await expect(page.getByTestId("social-kpi")).toBeVisible();
  return { setResponse: (next) => { current = next; } };
}

async function unlock(page) {
  await page.getByTestId("admin-key-input").fill(KEY);
  await page.getByTestId("admin-key-unlock").click();
  await expect(page.getByTestId("admin-key-unlocked")).toBeVisible();
}

test.describe("P17 Social KPI admin key", () => {
  test("without the key a clear hint shows and no write request is sent", async ({ page }) => {
    const errors = watchErrors(page);
    let targetPosts = 0;
    await page.route(/\/api\/competitors\/kpi\/targets(\?.*)?$/, (route) => {
      targetPosts += 1;
      return route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ error: "Admin authorization failed" }) });
    });
    await openKpi(page);

    await expect(page.getByTestId("admin-key-field")).toBeVisible();
    await page.getByTestId("kpi-target-edit").first().click();

    await expect(page.getByTestId("kpi-key-hint")).toContainText("Enter the admin key to edit targets.");
    await expect(page.getByTestId("kpi-target-input")).toHaveCount(0);
    expect(targetPosts, "no request may be sent without a key").toBe(0);
    await expect(page.getByTestId("social-kpi")).not.toContainText("403");
    await assertNoErrors(errors, "the locked Social KPI view");
  });

  test("after unlocking, adding a target sends the key and saves", async ({ page }) => {
    const errors = watchErrors(page);
    let seenKey = null;
    let setResponse = () => {};
    await page.route(/\/api\/competitors\/kpi\/targets(\?.*)?$/, (route) => {
      seenKey = route.request().headers()["x-admin-key"] || null;
      if (seenKey !== KEY) {
        return route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ error: "Admin authorization failed" }) });
      }
      setResponse(kpiResponse([{ ...baseRow, target: { ...baseRow.target, target: 1800, achieved: 1400 / 1800 } }]));
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ target: 1800 }) });
    });
    ({ setResponse } = await openKpi(page));

    await unlock(page);
    await page.getByTestId("kpi-target-edit").first().click();
    await page.getByTestId("kpi-target-input").fill("1800");
    await page.getByTestId("kpi-target-save").click();

    await expect(page.getByTestId("kpi-target-edit").first()).toContainText("1.8K");
    expect(seenKey).toBe(KEY);
    await expect(page.getByTestId("kpi-error")).toHaveCount(0);
    await assertNoErrors(errors, "the unlocked target edit");
  });

  test("the empty state points at Settings > Our brands", async ({ page }) => {
    await openKpi(page, { rows: [], ownAccounts: 0 });
    await expect(page.getByTestId("kpi-empty")).toContainText("Add our brands in Settings > Our brands.");
    await expect(page.getByTestId("admin-key-field")).toBeVisible();
  });

  test("screenshots at 1366 and 390", async ({ page }) => {
    const focus = async (testId) => {
      await page.getByTestId(testId).evaluate((el) => el.scrollIntoView({ block: "center", inline: "start" }));
      await page.waitForTimeout(100);
    };
    for (const viewport of [{ width: 1366, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await openKpi(page);
      await expect(page.getByTestId("kpi-row").first()).toBeVisible();
      await focus("admin-key-field");
      await shot(page, "p17", "social-kpi-key");
    }
    for (const viewport of [{ width: 1366, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await openKpi(page, { rows: [], ownAccounts: 0 });
      await expect(page.getByTestId("kpi-empty")).toBeVisible();
      await focus("kpi-empty");
      await shot(page, "p17", "social-kpi-empty");
    }
  });
});

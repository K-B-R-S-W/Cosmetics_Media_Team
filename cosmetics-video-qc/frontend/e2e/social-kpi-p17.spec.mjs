/**
 * P23 — Social KPI no longer asks for an admin key.
 *
 * The app already requires a Supabase session (middleware 401), so the target editor and
 * the CSV import work directly. Reading still needs no key. The empty state still points
 * at Settings > Our brands.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";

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

test.describe("P23 Social KPI without an admin key", () => {
  test("no admin-key element, and a target saves with no key header", async ({ page }) => {
    const errors = watchErrors(page);
    let seenKey = "unset";
    let setResponse = () => {};
    await page.route(/\/api\/competitors\/kpi\/targets(\?.*)?$/, (route) => {
      seenKey = route.request().headers()["x-admin-key"] || null;
      setResponse(kpiResponse([{ ...baseRow, target: { ...baseRow.target, target: 1800, achieved: 1400 / 1800 } }]));
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ target: 1800 }) });
    });
    ({ setResponse } = await openKpi(page));

    await expect(page.getByTestId("admin-key-field")).toHaveCount(0);
    await expect(page.getByTestId("kpi-key-hint")).toHaveCount(0);

    await page.getByTestId("kpi-target-edit").first().click();
    await expect(page.getByTestId("kpi-target-input")).toBeVisible();
    await page.getByTestId("kpi-target-input").fill("1800");
    await page.getByTestId("kpi-target-save").click();

    await expect(page.getByTestId("kpi-target-edit").first()).toContainText("1.8K");
    expect(seenKey).toBeNull();
    await expect(page.getByTestId("kpi-error-state")).toHaveCount(0);
    await assertNoErrors(errors, "the target editor without a key");
  });

  test("the CSV import opens with no key", async ({ page }) => {
    await openKpi(page);
    await page.getByTestId("kpi-import-open").click();
    await expect(page.getByTestId("kpi-import-dialog")).toBeVisible();
    await expect(page.getByTestId("admin-key-field")).toHaveCount(0);
  });

  test("the empty state points at Settings > Our brands and shows no key row", async ({ page }) => {
    await openKpi(page, { rows: [], ownAccounts: 0 });
    await expect(page.getByTestId("kpi-empty")).toContainText("Add our brands in Settings > Our brands.");
    await expect(page.getByTestId("admin-key-field")).toHaveCount(0);
  });

  test("a failed KPI load shows a clear error state, not an empty month list", async ({ page }) => {
    await installApiMocks(page, { competitors: [{ id: "c1", name: "Cosmetics.lk", platform: "instagram" }] });
    await page.route(/\/api\/competitors\/kpi\?.*$/, (route) =>
      route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Missing Supabase server credentials" }) }));
    await page.goto("/competitors");
    await page.getByTestId("tab-social-kpi").click();
    await expect(page.getByTestId("kpi-error-state")).toBeVisible();
    await expect(page.getByTestId("kpi-error-message")).toContainText("Missing Supabase server credentials");
    await expect(page.getByTestId("kpi-empty")).toHaveCount(0);
  });
});

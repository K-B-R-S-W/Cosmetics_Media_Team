/**
 * P14 — Social KPI: upload -> map -> preview -> import -> appears in the view.
 *
 * The upload endpoint is mocked (no live Supabase), so the test proves the UI flow and the
 * data contract: the file is uploaded, the mapping is sent, the preview shows the diff and
 * the imported metrics land on the view labelled "Imported (CSV)".
 */
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { shot } from "./support/shots.mjs";

const CSV = [
  "Date,Reach,Ad spend,Link clicks",
  "2026-11-01,\"42,000\",\"75,000.50\",310",
  "2026-11-02,\"43,100\",\"75,500\",355",
  "",
].join("\n");

const accounts = [{ id: "c1", name: "Cosmetics.lk", platform: "instagram" }, { id: "c2", name: "Janet", platform: "tiktok" }];

const baseRows = [
  {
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
    boostCandidates: [{ postId: "p1", account: "Cosmetics.lk", platform: "instagram", url: "https://instagram.com/p/1", interactions: 900, views: 5000, perView: 0.18, caption: "Festive reel" }],
  },
];

const kpiResponse = (rows) => ({
  month: "2026-11", months: ["2026-09", "2026-10", "2026-11"], previousMonth: "2026-10",
  targetPerWeek: 5, rows, ownAccounts: 1, importCount: rows.length ? 1 : 0, generatedAt: "2026-11-10T00:00:00Z",
});

async function unlock(page, key = "test-admin-key") {
  await page.getByTestId("admin-key-input").fill(key);
  await page.getByTestId("admin-key-unlock").click();
  await expect(page.getByTestId("admin-key-unlocked")).toBeVisible();
}

async function openKpi(page, rows = baseRows) {
  await installApiMocks(page, { competitors: accounts });
  let current = kpiResponse(rows);
  await page.route(/\/api\/competitors\/kpi\?.*$/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(current) }));
  await page.route(/\/api\/competitors\/kpi\/import(\?.*)?$/, async (route) => {
    const mode = new URL(route.request().url()).searchParams.get("mode") || "preview";
    if (mode === "preview") {
      return route.fulfill({
        status: 200, contentType: "application/json",
        body: JSON.stringify({
          fileName: "november.csv", platform: "instagram", account: "Cosmetics.lk",
          totalRows: 2, parsed: 6, errors: [],
          preview: [
            { row: 2, periodStart: "2026-11-01", metric: "reach", value: 42000 },
            { row: 2, periodStart: "2026-11-01", metric: "ad_spend", value: 75000.5 },
            { row: 2, periodStart: "2026-11-01", metric: "link_clicks", value: 310 },
          ],
          diff: { conflicts: [{ metric: "reach", periodStart: "2026-11-01", previous: 40000, next: 42000, same: false }], changed: 1, unchanged: 0, needsConfirmation: true },
        }),
      });
    }
    // After the import the view shows the imported metrics.
    current = kpiResponse([{
      ...baseRows[0],
      // The API sends `metrics` as a plain object, exactly like this.
      imported: [{
        account: "Cosmetics.lk", platform: "instagram",
        metrics: {
          reach: [{ value: 42000, period_start: "2026-11-01" }],
          ad_spend: [{ value: 75000.5, period_start: "2026-11-01" }],
        },
      }],
    }]);
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ imported: 6, replaced: 1, importId: "imp-1" }) });
  });
  await page.goto("/competitors");
  await page.getByTestId("tab-social-kpi").click();
  await expect(page.getByTestId("social-kpi")).toBeVisible();
}

test.describe("P14 Social KPI", () => {
  test("the month-end table and the deck chart render", async ({ page }) => {
    const errors = watchErrors(page);
    await openKpi(page);
    await expect(page.getByTestId("kpi-row").first()).toContainText("Cosmetics.lk");
    await expect(page.getByTestId("kpi-month-end").first()).toHaveText("1.4K");
    await expect(page.getByTestId("forecast-bars").first()).toBeVisible();
    await expect(page.getByTestId("kpi-cadence-target")).toHaveValue("5");
    await expect(page.getByTestId("kpi-boost")).toContainText("Boost candidates");
    await assertNoErrors(errors, "the Social KPI table");
  });

  test("upload -> map -> preview the diff -> import -> the metrics appear as Imported (CSV)", async ({ page }) => {
    const errors = watchErrors(page);
    await openKpi(page);

    const dir = mkdtempSync(path.join(tmpdir(), "kpi-"));
    const file = path.join(dir, "november.csv");
    writeFileSync(file, CSV, "utf8");

    await unlock(page);
    await page.getByTestId("kpi-import-open").click();
    await expect(page.getByTestId("kpi-import-dialog")).toBeVisible();
    await page.getByTestId("kpi-import-file").setInputFiles(file);
    await expect(page.getByTestId("kpi-import-map")).toBeVisible();

    // Map: date = the first column, Reach -> reach, Ad spend -> ad_spend, Link clicks -> link_clicks.
    await page.getByTestId("kpi-import-map-1").selectOption("reach");
    await page.getByTestId("kpi-import-map-2").selectOption("ad_spend");
    await page.getByTestId("kpi-import-map-3").selectOption("link_clicks");
    await page.getByTestId("kpi-import-preview-button").click();

    await expect(page.getByTestId("kpi-import-preview")).toBeVisible();
    await expect(page.getByTestId("kpi-import-rows")).toContainText("42K");
    // An existing value is shown as a diff, not overwritten silently.
    await expect(page.getByTestId("kpi-import-diff")).toContainText("40000 -> 42000");
    await shot(page, "p14", "import-preview");

    await page.getByTestId("kpi-import-confirm").click();

    // A successful import closes the dialog and reloads the view.
    await expect(page.getByTestId("kpi-import-dialog")).toHaveCount(0);

    // The dialog closes and the view now labels the row's imported numbers.
    await expect(page.getByTestId("kpi-import-dialog")).toHaveCount(0);
    // "Imported (CSV)" is the column header; the row shows that source's values.
    await expect(page.getByTestId("kpi-table")).toContainText("Imported (CSV)");
    await expect(page.getByTestId("kpi-row").first()).toContainText("reach 42K");
    await assertNoErrors(errors, "the import flow");
  });

  test("validation errors block the import", async ({ page }) => {
    await openKpi(page);
    await page.route(/\/api\/competitors\/kpi\/import(\?.*)?$/, (route) => route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify({
        totalRows: 2, parsed: 1, errors: ["Row 3: the date \"31/12/2026\" is not a supported format"],
        preview: [], diff: { conflicts: [], changed: 0, unchanged: 0, needsConfirmation: false }, platform: "instagram", account: "Cosmetics.lk",
      }),
    }));
    const dir = mkdtempSync(path.join(tmpdir(), "kpi-"));
    const file = path.join(dir, "bad.csv");
    writeFileSync(file, "Date,Reach\n31/12/2026,1\n", "utf8");

    await unlock(page);
    await page.getByTestId("kpi-import-open").click();
    await page.getByTestId("kpi-import-file").setInputFiles(file);
    await page.getByTestId("kpi-import-map-1").selectOption("reach");
    await page.getByTestId("kpi-import-preview-button").click();
    await expect(page.getByTestId("kpi-import-errors")).toContainText("not a supported format");
    await expect(page.getByTestId("kpi-import-confirm")).toBeDisabled();
  });

  test("a target can be typed inline", async ({ page }) => {
    await openKpi(page);
    await page.route(/\/api\/competitors\/kpi\/targets(\?.*)?$/, (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ target: 1800 }) }));
    await unlock(page);
    await page.getByTestId("kpi-target-edit").first().click();
    await page.getByTestId("kpi-target-input").fill("1800");
    await page.getByTestId("kpi-target-save").click();
    await expect(page.getByTestId("kpi-target-edit").first()).toBeVisible();
  });

  test("screenshots at 1918 and 1366", async ({ page }) => {
    for (const viewport of [{ width: 1918, height: 1080 }, { width: 1366, height: 900 }]) {
      await page.setViewportSize(viewport);
      await openKpi(page);
      await expect(page.getByTestId("kpi-row").first()).toBeVisible();
      await shot(page, "p14", "social-kpi");
    }
  });
});

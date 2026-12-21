import fs from "node:fs";

import { test, expect } from "@playwright/test";
import ExcelJS from "exceljs";

import { buildWorkbookBuffer } from "../src/lib/productIntel/exportWorkbook.js";
import { installApiMocks } from "./support/mockApi.mjs";
import { installProductIntelMocks } from "./support/productIntelMock.mjs";

/**
 * The Product Intel "Export Excel" button: where it is, how it looks next to
 * Competitor Intel's secondary button, what it downloads, and what it does when the
 * server fails. The route is mocked with a REAL workbook built by the same code the
 * server uses, so the file the test opens is the file a buyer would get.
 */

const NOW = Date.parse("2026-12-19T06:00:00Z");
const FILE = "supplement-vault-product-intel-2026-12-19.xlsx";

const sampleData = {
  brandPresence: {
    competitors: [{ id: "s1", domain: "kikibeauty.lk", notFullyScanned: false }],
    rows: [
      { brand: "CeraVe", weCarry: "Yes", ourProducts: 3, ourInStock: 2, competitorsCarrying: 1, ourRank: 1, rankedAmong: 2, cells: { s1: 2 } },
    ],
  },
  comparison: [
    {
      brand: "CeraVe", product: "CeraVe SA Smoothing Cleanser 473ml", size: "473 ml", sku: "CER01",
      ourRegular: 15950, ourSale: null, ourPrice: 15950, ourStock: "In stock",
      store: "kikibeauty.lk", theirTitle: "CeraVe SA Smoothing Cleanser", theirPrice: 14000, theirRegular: 14000,
      theirStock: "In stock", lastSeen: new Date(Date.UTC(2026, 11, 18)), url: "https://kikibeauty.lk/p/1",
      gapLkr: -1950, gapPct: -12.2, position: "Competitor cheaper", cheapest: "Yes",
      ourUnit: 3372.9, theirUnit: 2960.4, move: "Price decrease", prevPrice: 14500, moveLkr: -500, movePct: -3.4,
      movedOn: new Date(Date.UTC(2026, 11, 16)), moves30: 2, stockMove: "", stockMovedOn: null,
      confidence: "Barcode-verified", flags: "", edition: "Same", recordStatus: "Matched",
    },
  ],
  changes: [],
  meta: { exportedAt: NOW, windowDays: 30, counts: { brands: 1, comparison: 1, changes: 0 } },
};

let workbook;
test.beforeAll(async () => {
  workbook = await buildWorkbookBuffer(sampleData, { brandName: "Supplement Vault" });
});

/** Console errors, page errors, failed requests and 4xx/5xx are findings (A2.3). */
function watch(page, { allow = [] } = {}) {
  const findings = [];
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type())) findings.push(`console ${message.type()}: ${message.text()}`);
  });
  page.on("pageerror", (error) => findings.push(`pageerror: ${error.message}`));
  page.on("requestfailed", (request) => findings.push(`requestfailed: ${request.url()}`));
  page.on("response", (response) => {
    if (response.status() >= 400 && !allow.some((pattern) => pattern.test(response.url()))) {
      findings.push(`http ${response.status()}: ${response.url()}`);
    }
  });
  return findings;
}

/** The sidebar's system badge calls this; mock it so an unrelated 503 hides no real finding. */
async function mockHealth(page) {
  await page.route("**/api/health/detail", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ version: 1, status: "ok", reason: "ok", worker: "online", deployPaused: false, heartbeatFreshness: "fresh", timestamp: "2026-12-15T06:00:00.000Z", onDemandWorker: false, queue: { analysisQueued: 0, analysisRunning: 0, scraperQueued: 0, scraperRunning: 0, oldestQueuedAt: null, queuedAgeSec: 0 }, displayState: "ok" }),
    }));
}

async function mockExport(page, { delay = 0, fail = false } = {}) {
  const state = { calls: 0 };
  await page.route("**/api/product-intel/export", async (route) => {
    state.calls += 1;
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    if (fail) {
      await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "The database took too long." }) });
      return;
    }
    await route.fulfill({
      status: 200,
      headers: {
        "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "content-disposition": `attachment; filename="${FILE}"`,
        "x-export-rows": "1,1,0",
      },
      body: workbook,
    });
  });
  return state;
}

test.describe("Export Excel button", () => {
  test("is a secondary button that matches Competitor Intel's secondary style", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await installApiMocks(page);
    await page.goto("/competitors");
    const reference = page.getByTestId("schedule-control");
    await expect(reference).toBeVisible({ timeout: 20000 });
    const props = ["paddingTop", "paddingLeft", "borderTopLeftRadius", "fontSize", "fontWeight", "backgroundColor", "borderTopColor", "borderTopWidth"];
    const read = (locator) =>
      locator.evaluate((node, names) => {
        const style = getComputedStyle(node);
        return Object.fromEntries(names.map((name) => [name, style[name]]));
      }, props);
    const expected = await read(reference);

    await installProductIntelMocks(page);
    await mockHealth(page);
    await page.goto("/product-intel?tab=prices");
    const actual = await read(page.getByTestId("product-export"));
    for (const name of props) expect(actual[name], name).toBe(expected[name]);
  });

  for (const tab of ["prices", "brands", "changes", "review"]) {
    test(`sits top-right of the title row on the ${tab} tab`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const findings = watch(page);
      await installProductIntelMocks(page);
    await mockHealth(page);
      await page.goto(`/product-intel?tab=${tab}`);
      const button = page.getByTestId("product-export");
      await expect(button).toBeVisible();
      await expect(button).toHaveText(/Export Excel/);
      const box = await button.boundingBox();
      const title = await page.getByRole("heading", { name: "Product Intel" }).boundingBox();
      const card = await page.getByTestId("product-intel-status-card").boundingBox();
      expect(box.y + box.height, "above the status card").toBeLessThan(card.y);
      expect(Math.abs(box.y + box.height / 2 - (title.y + title.height / 2)), "level with the title").toBeLessThan(40);
      expect(box.x + box.width, "right-aligned with the card").toBeGreaterThan(card.x + card.width - 8);
      expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width + 1);
      expect(findings).toEqual([]);
    });
  }

  test("downloads a real workbook with 3 sheets and says what it saved", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const findings = watch(page);
    await installProductIntelMocks(page);
    await mockHealth(page);
    const state = await mockExport(page, { delay: 700 });
    await page.goto("/product-intel?tab=prices");

    const button = page.getByTestId("product-export");
    const download = page.waitForEvent("download");
    await button.click();
    // While the server builds the file the button is busy and cannot be clicked twice.
    await expect(button).toBeDisabled();
    await expect(button).toHaveText(/Preparing Excel/);
    await expect(button).toHaveAttribute("aria-busy", "true");
    await page.screenshot({ path: "test-results/claude/export-busy-1440.png" });

    const file = await download;
    expect(file.suggestedFilename()).toBe(FILE);
    const saved = await file.path();
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(fs.readFileSync(saved));
    expect(book.worksheets.map((sheet) => sheet.name)).toEqual(["Brand Presence", "Product vs Competitors", "Price Changes"]);
    expect(book.getWorksheet("Product vs Competitors").getRow(2).getCell(12).value).toBe(14000); // "Their price", one right of the new Priority

    await expect(page.getByTestId("scan-toast")).toContainText(`Downloaded ${FILE}: 1 brands, 1 comparison rows, 0 price changes.`);
    await expect(button).toBeEnabled();
    await expect(button).toHaveText(/Export Excel/);
    expect(state.calls).toBe(1);
    await page.screenshot({ path: "test-results/claude/export-done-1440.png" });
    expect(findings).toEqual([]);
  });

  test("a server failure shows a readable error with Retry, and Retry recovers", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // The 500 is the thing under test, so it is allowed; anything else is a finding.
    const findings = watch(page, { allow: [/\/api\/product-intel\/export/] });
    await installProductIntelMocks(page);
    await mockHealth(page);
    let failing = true;
    await page.route("**/api/product-intel/export", async (route) => {
      if (failing) {
        await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "The database took too long." }) });
      } else {
        await route.fulfill({
          status: 200,
          headers: { "content-type": "application/octet-stream", "content-disposition": `attachment; filename="${FILE}"`, "x-export-rows": "1,1,0" },
          body: workbook,
        });
      }
    });
    await page.goto("/product-intel?tab=prices");

    await page.getByTestId("product-export").click();
    const alert = page.getByTestId("export-error");
    await expect(alert).toBeVisible();
    await expect(alert).toContainText("The Excel export failed. The database took too long.");
    await expect(page.getByTestId("product-export")).toBeEnabled();
    await page.screenshot({ path: "test-results/claude/export-error-1440.png" });

    failing = false;
    const download = page.waitForEvent("download");
    await alert.getByRole("button", { name: "Retry" }).click();
    expect((await download).suggestedFilename()).toBe(FILE);
    await expect(alert).toHaveCount(0);
    expect(findings.filter((item) => !item.includes("Failed to load resource"))).toEqual([]);
  });

  for (const [width, height] of [[820, 1100], [390, 844]]) {
    test(`fits at ${width}px without horizontal scroll`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      const findings = watch(page);
      await installProductIntelMocks(page);
    await mockHealth(page);
      await mockExport(page);
      await page.goto("/product-intel?tab=prices");
      const button = page.getByTestId("product-export");
      await expect(button).toBeVisible();
      const box = await button.boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, "no horizontal scroll").toBeLessThanOrEqual(0);
      await page.screenshot({ path: `test-results/claude/export-button-${width}.png` });
      expect(findings).toEqual([]);
    });
  }
});

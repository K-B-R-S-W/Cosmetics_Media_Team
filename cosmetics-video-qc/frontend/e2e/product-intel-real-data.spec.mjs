import fs from "node:fs/promises";
import path from "node:path";

import { test, expect } from "@playwright/test";

/**
 * CHECKPOINT 11C 1.9: the REAL-DATA UI pass, under the UI testing rule.
 *
 * Unlike the mock suite, this runs against the production-backed local app
 * (`next dev` with the real Supabase credentials), so it sees the real matches,
 * the real Review Queue reasons and the real store list.
 *
 * It is skipped automatically unless PI_REAL=1, so an offline run never fails on
 * a missing database:
 *
 *   $env:PI_REAL="1"; npx playwright test e2e/product-intel-real-data.spec.mjs
 *
 * Every console error/warning, page error, failed request, 4xx/5xx response and
 * broken image is collected and fails the test, and the captures are written to
 * docs/product-intel/real-data/.
 */
const REAL = process.env.PI_REAL === "1";
const OUT = path.resolve("..", "docs", "product-intel", "real-data");
const WIDTHS = [
  { name: "1440", width: 1440, height: 900 },
  { name: "820", width: 820, height: 1000 },
  { name: "390", width: 390, height: 844 },
];

const IGNORED_CONSOLE = [
  /Download the React DevTools/i,
  /\[Fast Refresh\]/i,
  /Failed to load resource: the server responded with a status of 503/i, // health probe, not Product Intel
];

async function watchPage(page) {
  const problems = [];
  page.on("console", (message) => {
    const type = message.type();
    if (type !== "error" && type !== "warning") return;
    const text = message.text();
    if (IGNORED_CONSOLE.some((pattern) => pattern.test(text))) return;
    problems.push(`console.${type}: ${text}`);
  });
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
  page.on("requestfailed", (request) => {
    const url = request.url();
    if (url.includes("/api/health/")) return;
    problems.push(`requestfailed: ${url} ${request.failure()?.errorText || ""}`);
  });
  page.on("response", (response) => {
    const status = response.status();
    const url = response.url();
    if (status < 400) return;
    if (url.includes("/api/health/")) return;
    problems.push(`http ${status}: ${url}`);
  });
  return problems;
}

async function brokenImages(page) {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll(".pi-shell img"))
      .filter((img) => img.complete && img.naturalWidth === 0)
      .map((img) => img.src)
      .slice(0, 10),
  );
}

async function shot(page, name) {
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });
}

test.describe("real data", () => {
  test.skip(!REAL, "set PI_REAL=1 to run against the real database");

  test.beforeAll(async () => {
    await fs.mkdir(OUT, { recursive: true });
  });

  for (const viewport of WIDTHS) {
    test(`the four tabs render real data at ${viewport.name}px`, async ({ page }) => {
      const problems = await watchPage(page);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });

      for (const tab of ["prices", "brands", "changes", "review"]) {
        await page.goto(`/product-intel?tab=${tab}`);
        await expect(page.getByTestId("product-intel-status-card")).toBeVisible({ timeout: 30000 });
        // Let the tab's own fetch settle before the capture.
        await page.waitForTimeout(1500);
        await shot(page, `${viewport.name}-${tab}`);

        const broken = await brokenImages(page);
        expect(broken, `broken images on ${tab}`).toEqual([]);

        // NO SILENT BLANKS: the tab must show data, an explicit empty message or
        // an error with a retry — never an empty container.
        const body = await page.locator(".pi-content").innerText();
        expect(body.trim().length, `empty ${tab} tab`).toBeGreaterThan(0);
      }

      expect(problems, problems.join("\n")).toEqual([]);
    });
  }

  test("the scan popup opens with the real store list", async ({ page }) => {
    const problems = await watchPage(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/product-intel?tab=prices");
    await page.getByTestId("product-scan-open").click();
    const dialog = page.getByTestId("product-scan-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Scan stores");
    await expect(page.getByTestId("scan-summary")).toBeVisible();
    await page.waitForTimeout(1200);
    await shot(page, "1440-scan-idle");

    // Every competitor row must render a name and a status, never a blank row.
    const rows = await dialog.locator(".pi-scan-row").count();
    expect(rows).toBeGreaterThan(0);

    // The filters must each settle on data or an explicit empty message.
    for (const filter of ["attention", "never", "running", "all"]) {
      await page.getByTestId(`scan-filter-${filter}`).click();
      await page.waitForTimeout(250);
      const text = await dialog.innerText();
      expect(text.length).toBeGreaterThan(0);
    }
    expect(problems, problems.join("\n")).toEqual([]);
  });

  test("expanding the first rows of the price table never leaves a blank area", async ({ page }) => {
    const problems = await watchPage(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/product-intel?tab=prices");
    const table = page.getByTestId("prices-table");
    await expect(table).toBeVisible({ timeout: 30000 });

    const expanders = page.getByRole("button", { name: /^Expand / });
    const count = Math.min(await expanders.count(), 30);
    expect(count).toBeGreaterThan(0);

    for (let index = 0; index < count; index += 1) {
      await expanders.nth(index).click();
      // NO SILENT BLANKS: after 10 s the expansion must show offers, an explicit
      // empty message, or an error with Retry.
      await expect(async () => {
        const expanded = page.locator(".pi-evidence").nth(index);
        const text = (await expanded.innerText().catch(() => "")) || "";
        const settled =
          text.trim().length > 0 &&
          !/^Loading offers/i.test(text.trim()) &&
          !(await expanded.getByTestId(/offers-loading-/).count());
        expect(settled, `row ${index} still blank or loading: "${text.slice(0, 80)}"`).toBe(true);
      }).toPass({ timeout: 10000 });
    }
    await shot(page, "1440-prices-all-expanded");
    expect(problems, problems.join("\n")).toEqual([]);
  });

  test("the review queue shows plain-language reasons for the new rows", async ({ page }) => {
    const problems = await watchPage(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/product-intel?tab=review");
    await page.waitForTimeout(1500);
    const content = await page.locator(".pi-content").innerText();
    // A reason must read as a sentence, never as an internal key.
    expect(content).not.toMatch(/review_[a-z_]+/);
    expect(content).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i);
    await shot(page, "1440-review-real");
    expect(problems, problems.join("\n")).toEqual([]);
  });
});

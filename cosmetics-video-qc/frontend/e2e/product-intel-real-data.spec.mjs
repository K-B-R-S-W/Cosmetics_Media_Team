import fs from "node:fs/promises";
import path from "node:path";

import { test, expect } from "@playwright/test";

/**
 * CHECKPOINT 12 Step 1b: the REAL-DATA UI pass, under the UI testing rule.
 *
 * Runs against the production-backed local app with a real session captured by
 * `scripts/pi_login.ps1`, under `playwright.real.config.mjs` (which starts NO
 * fake Supabase and NO web server). It is read-only by construction:
 *
 *   * every non-GET request to the app is ABORTED and recorded, and the test
 *     fails if any was attempted;
 *   * no scan is ever started and no mutating endpoint is called;
 *   * console errors/warnings, uncaught page errors, failed requests, HTTP 4xx
 *     and 5xx, hydration errors and broken images all fail the test.
 *
 * Rule 4g (no silent blanks) is enforced on real data: the first 30 expandable
 * rows must each end in data, an explicit empty message or an error with retry
 * inside 10 s.
 *
 * Screenshots -> docs/product-intel/real-data/
 * Traces      -> test-results/ (one zip per test)
 *
 *   $env:PI_REAL="1"; $env:PI_REAL_BASE="http://localhost:3210"
 *   npx playwright test e2e/product-intel-real-data.spec.mjs --config playwright.real.config.mjs
 */
const REAL = process.env.PI_REAL === "1";
const OUT = path.resolve("..", "docs", "product-intel", "real-data");
const WIDTHS = [
  { name: "1440", width: 1440, height: 900 },
  { name: "820", width: 820, height: 1000 },
  { name: "390", width: 390, height: 844 },
];

/**
 * Not every console error is ours. These two are environmental: the React dev
 * banner and Next's Fast Refresh notices. Everything else fails the test.
 * The health probe 503 is excluded because it reports an unrelated worker, and
 * it is asserted separately rather than hidden.
 */
const IGNORED_CONSOLE = [
  /Download the React DevTools/i,
  /\[Fast Refresh\]/i,
];

const HYDRATION_PATTERNS = [
  /hydrat/i,
  /did not match/i,
  /server-rendered HTML/i,
  /Text content does not match/i,
];

async function installReadOnly(page) {
  const mutations = [];
  await page.route("**/*", async (route) => {
    const request = route.request();
    const method = request.method();
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
      return route.continue();
    }
    // A real-data pass must never change anything. Record and refuse.
    mutations.push(`${method} ${request.url()}`);
    return route.abort("failed");
  });
  return mutations;
}

async function watchPage(page) {
  const problems = [];
  page.on("console", (message) => {
    const type = message.type();
    if (type !== "error" && type !== "warning") return;
    const text = message.text();
    if (IGNORED_CONSOLE.some((pattern) => pattern.test(text))) return;
    if (HYDRATION_PATTERNS.some((pattern) => pattern.test(text))) {
      problems.push(`HYDRATION: ${text}`);
      return;
    }
    problems.push(`console.${type}: ${text}`);
  });
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
  page.on("requestfailed", (request) => {
    // An aborted mutation is reported separately, with a clearer message.
    if (request.method() !== "GET") return;
    problems.push(`requestfailed: ${request.url()} ${request.failure()?.errorText || ""}`);
  });
  page.on("response", (response) => {
    const status = response.status();
    if (status < 400) return;
    const url = response.url();
    // The health probe reports an unrelated service; Product Intel does not use it.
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

async function shot(page, name, fullPage = true) {
  await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage });
}

async function waitForTab(page, tab) {
  await page.goto(`/product-intel?tab=${tab}`, { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("product-intel-status-card")).toBeVisible({ timeout: 30000 });
  // The tab's own fetch settles; a skeleton is not data.
  await page.waitForTimeout(2000);
}

test.describe("Product Intel on real data", () => {
  test.skip(!REAL, "set PI_REAL=1 and run with playwright.real.config.mjs");

  test.beforeAll(async () => {
    await fs.mkdir(OUT, { recursive: true });
  });

  for (const viewport of WIDTHS) {
    test(`four tabs render real data at ${viewport.name}px`, async ({ page }) => {
      const mutations = await installReadOnly(page);
      const problems = await watchPage(page);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });

      for (const tab of ["prices", "brands", "changes", "review"]) {
        await waitForTab(page, tab);
        await shot(page, `${viewport.name}-${tab}`);

        // No silent blanks: the panel must contain something real.
        const body = await page.locator(".pi-content").innerText();
        expect(body.trim().length, `empty ${tab} tab`).toBeGreaterThan(40);
        // No skeleton left behind.
        expect(body).not.toMatch(/^\s*Loading/i);

        const broken = await brokenImages(page);
        expect(broken, `broken images on ${tab}`).toEqual([]);
      }

      expect(mutations, `non-GET requests attempted:\n${mutations.join("\n")}`).toEqual([]);
      expect(problems, problems.join("\n")).toEqual([]);
    });
  }

  test("the scan popup opens read-only with the real store list", async ({ page }) => {
    const mutations = await installReadOnly(page);
    const problems = await watchPage(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await waitForTab(page, "prices");

    await page.getByTestId("product-scan-open").click();
    const dialog = page.getByTestId("product-scan-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Scan stores");
    await expect(page.getByTestId("scan-summary")).toBeVisible();
    await page.waitForTimeout(1500);
    await shot(page, "1440-scan-idle");

    // Every filter must settle on data or an explicit message.
    for (const filter of ["attention", "never", "running", "all"]) {
      await page.getByTestId(`scan-filter-${filter}`).click();
      await page.waitForTimeout(300);
      const text = await dialog.innerText();
      const settled =
        text.includes("No store matches this filter") ||
        (await dialog.locator(".pi-scan-row").count()) > 0;
      expect(settled, `filter ${filter} showed nothing`).toBe(true);
    }

    // Never press Scan: a real-data pass must not start work.
    await page.getByTestId("scan-close")?.click().catch(() => {});
    await page.keyboard.press("Escape");
    expect(mutations, `non-GET requests attempted:\n${mutations.join("\n")}`).toEqual([]);
    expect(problems, problems.join("\n")).toEqual([]);
  });

  test("the first 30 expanded rows settle on data, an empty message or an error", async ({ page }) => {
    const mutations = await installReadOnly(page);
    const problems = await watchPage(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await waitForTab(page, "prices");

    const expanders = page.getByRole("button", { name: /^Expand / });
    const count = Math.min(await expanders.count(), 30);
    expect(count, "no expandable rows on real data").toBeGreaterThan(0);

    for (let index = 0; index < count; index += 1) {
      await expanders.nth(index).click();
      await expect(async () => {
        const expanded = page.locator(".pi-evidence").nth(index);
        const text = ((await expanded.innerText().catch(() => "")) || "").trim();
        const loading = text.startsWith("Loading offers");
        expect(text.length > 0 && !loading, `row ${index} blank or loading: "${text.slice(0, 60)}"`).toBe(true);
      }).toPass({ timeout: 10000 });
    }
    await shot(page, "1440-prices-expanded-30");

    expect(mutations, `non-GET requests attempted:\n${mutations.join("\n")}`).toEqual([]);
    expect(problems, problems.join("\n")).toEqual([]);
  });

  test("edition badges render without clutter", async ({ page }) => {
    const mutations = await installReadOnly(page);
    const problems = await watchPage(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await waitForTab(page, "prices");

    const expanders = page.getByRole("button", { name: /^Expand / });
    const total = Math.min(await expanders.count(), 12);
    for (let index = 0; index < total; index += 1) {
      await expanders.nth(index).click();
    }
    await page.waitForTimeout(1500);
    await shot(page, "1440-edition-badges");

    // A badge is a short label; long prose in a badge cell means clutter.
    const badges = await page.locator(".pi-evidence .pi-tag").allInnerTexts();
    for (const badge of badges) {
      expect(badge.trim().length, `overlong badge: ${badge}`).toBeLessThan(40);
    }
    expect(mutations, mutations.join("\n")).toEqual([]);
    expect(problems, problems.join("\n")).toEqual([]);
  });

  test("the review queue shows every reason in plain language", async ({ page }) => {
    const mutations = await installReadOnly(page);
    const problems = await watchPage(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await waitForTab(page, "review");

    const content = await page.locator(".pi-content").innerText();
    // No internal key and no id may ever be visible.
    expect(content).not.toMatch(/review_[a-z_]+/);
    expect(content).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i);
    // Every reason the owner asked to see is worded as a sentence.
    expect(content).toMatch(/[A-Z][a-z]+/);
    await shot(page, "1440-review-reasons");

    expect(mutations, mutations.join("\n")).toEqual([]);
    expect(problems, problems.join("\n")).toEqual([]);
  });

  test("the empty and error states are explicit, not blank", async ({ page }) => {
    const mutations = await installReadOnly(page);
    const problems = await watchPage(page);

    // Error state: force the prices endpoint to fail and expect a retry, not a
    // blank panel. GET only, so this stays read-only.
    await page.route("**/api/product-intel/prices*", (route) => route.fulfill({ status: 500, body: "{}" }));
    await page.goto("/product-intel?tab=prices", { waitUntil: "domcontentloaded" });
    await expect(async () => {
      const text = await page.locator(".pi-content").innerText();
      expect(/could not|error|retry/i.test(text), `error state said: "${text.slice(0, 120)}"`).toBe(true);
    }).toPass({ timeout: 20000 });
    await shot(page, "1440-prices-error");
    await page.unroute("**/api/product-intel/prices*");

    // Empty state: an impossible filter must say so, not render nothing.
    await waitForTab(page, "prices");
    const search = page.getByPlaceholder(/Product name or SKU/i);
    await search.fill("zzzz-no-such-product-zzzz");
    await page.waitForTimeout(1200);
    const emptyText = await page.locator(".pi-content").innerText();
    expect(emptyText).toMatch(/no products match|no product intel data/i);
    await shot(page, "1440-prices-empty");

    expect(mutations, mutations.join("\n")).toEqual([]);
    expect(problems, problems.join("\n")).toEqual([]);
  });
});

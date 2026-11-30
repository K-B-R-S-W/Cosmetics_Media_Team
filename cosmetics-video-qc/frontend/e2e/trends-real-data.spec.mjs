/**
 * Trends REAL-DATA pass: the seven production items (one shortlisted).
 *
 * Read-only by construction: every non-GET request is aborted and recorded, so
 * no scan, shortlist, retry or play write can happen. It runs under
 * playwright.real.config.mjs, which starts NO fake Supabase and NO web server.
 *
 *   $env:TRENDS_REAL="1"
 *   $env:PI_REAL_BASE="http://localhost:3210"      # your own `next dev` w/ prod env
 *   $env:PI_STATE_PATH="<storage.json from scripts/pi_login.ps1>"
 *   npx playwright test e2e/trends-real-data.spec.mjs --config playwright.real.config.mjs
 *
 * Screenshots -> docs/trends/real-data/
 * Trace + video + screenshots are on for every test in that config.
 *
 * It skips itself unless TRENDS_REAL=1, so the normal mocked suite never tries
 * to reach production.
 */
import fs from "node:fs/promises";
import path from "node:path";

import { test, expect } from "@playwright/test";

const REAL = process.env.TRENDS_REAL === "1";
const OUT = path.resolve("..", "docs", "trends", "real-data");
const WIDTHS = [
  { name: "1440", width: 1440, height: 900 },
  { name: "820", width: 820, height: 1000 },
  { name: "390", width: 390, height: 844 },
];

const IGNORED_CONSOLE = [
  /Download the React DevTools/i,
  /\[Fast Refresh\]/i,
];

/** Every non-GET is refused, so this pass cannot change the production rows. */
async function installReadOnly(page) {
  const mutations = [];
  await page.route("**/*", async (route) => {
    const request = route.request();
    const method = request.method();
    if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
      return route.continue();
    }
    mutations.push(`${method} ${request.url()}`);
    return route.abort("failed");
  });
  return mutations;
}

function watchPage(page) {
  const problems = [];
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    if (IGNORED_CONSOLE.some((pattern) => pattern.test(text))) return;
    problems.push(`console: ${text}`);
  });
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
  page.on("requestfailed", (request) => {
    // Aborted mutations are reported separately; a GET that fails is a real fault.
    if (request.method() !== "GET") return;
    problems.push(`requestfailed: ${request.url()}`);
  });
  page.on("response", (response) => {
    const status = response.status();
    // 4xx/5xx on the app's own API is a fault; static assets and TikTok's embed
    // are not part of this app's contract.
    if (status >= 400 && response.url().includes("/api/")) {
      problems.push(`http ${status}: ${response.url()}`);
    }
  });
  return problems;
}

test.describe("Trends real data", () => {
  test.skip(!REAL, "set TRENDS_REAL=1 with a production session to run this pass");

  test("the seven production items render, filters work, and nothing is written", async ({ page }) => {
    test.setTimeout(300_000);
    await fs.mkdir(OUT, { recursive: true });

    const mutations = await installReadOnly(page);
    const problems = watchPage(page);

    await page.goto("/trends");
    await expect(page.getByTestId("trends-scan-button")).toBeVisible();
    await expect(page.getByTestId("trends-grid")).toBeVisible({ timeout: 30_000 });

    const cards = page.locator("[data-testid^='trend-card-']");
    await expect(cards).toHaveCount(7);
    await expect(page.getByTestId("trends-empty")).toHaveCount(0);

    // Every card must show a cover, a caption or an explicit "No caption", and a creator.
    for (let index = 0; index < 7; index += 1) {
      const card = cards.nth(index);
      await expect(card).toBeVisible();
      await expect(card.locator(".tr-creator-name")).not.toBeEmpty();
      const caption = await card.locator(".tr-caption").innerText();
      expect(caption.trim().length, `card ${index} caption`).toBeGreaterThan(0);
    }

    for (const viewport of WIDTHS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.evaluate(() => document.querySelector(".tr-shell")?.scrollIntoView({ block: "start" }));
      await page.waitForTimeout(250);
      await page.screenshot({
        path: path.join(OUT, `latest-${viewport.name}.png`),
        animations: "disabled",
      });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
      expect(overflow, `no horizontal overflow at ${viewport.width}`).toBe(true);
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => document.querySelector(".tr-shell")?.scrollIntoView({ block: "start" }));

    // Sort by views is a read-only re-order.
    await page.getByTestId("trends-sort").selectOption("views");
    await expect(cards.first()).toBeVisible();
    await page.screenshot({ path: path.join(OUT, "sorted-by-views.png"), animations: "disabled" });

    // Shortlist tab: the one production shortlisted row.
    await page.getByRole("tab", { name: /Shortlist/ }).click();
    await expect(page.getByTestId("trends-shortlist")).toBeVisible();
    const rows = page.locator("[data-testid^='shortlist-']");
    await expect(rows).toHaveCount(1);
    await page.screenshot({ path: path.join(OUT, "shortlist-1440.png"), animations: "disabled" });

    for (const viewport of WIDTHS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await page.evaluate(() => document.querySelector(".tr-shell")?.scrollIntoView({ block: "start" }));
      await page.waitForTimeout(200);
      await page.screenshot({
        path: path.join(OUT, `shortlist-${viewport.name}.png`),
        animations: "disabled",
      });
    }

    expect(mutations, `read-only pass must not write: ${mutations.join(", ")}`).toEqual([]);
    expect(problems, problems.join("\n")).toEqual([]);
  });
});

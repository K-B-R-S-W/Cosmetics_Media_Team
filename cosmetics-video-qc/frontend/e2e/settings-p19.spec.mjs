/**
 * P19 — Settings layout at 1366, 1918 and 390 for every tab.
 *
 * The 1,040px Tracked Competitors table must scroll inside its own container; the page
 * itself must never be wider than the viewport. The model routing card is read-only and
 * prints the real env values; the monthly ceiling is labelled "Not enforced".
 */
import { test, expect } from "@playwright/test";

const SETTINGS = {
  brand: {
    prohibitedClaims: "cure, permanent cure",
    mandatoryCta: "Shop at cosmetics.lk",
    transformationDisclaimer: "Individual results may vary.",
  },
  platforms: {
    hookWindowSec: 3,
    minSceneChanges: 2,
    targetLufs: "-14.0 LUFS",
    voiceMusicHeadroom: "+6.0 dB",
    tiktokMaxDuration: "60s max",
    reelsMaxDuration: "90s max",
    shortsMaxDuration: "60s max",
  },
  cost: {
    dailySpendCap: 20,
    monthlyBudgetCeiling: 50,
    primaryVisionModel: "gemini-3.1-pro-preview",
    transcriptionProvider: "gemini-2.5-flash",
    fallbackPolicy: "Single key",
  },
  modelRouting: {
    visionModel: "gemini-3.1-pro-preview",
    transcribeModel: "gemini-2.5-flash",
    fallbackPolicy: "Single key, retried with backoff; a 402/429 stops the batch",
    monthlyBudgetEnforced: false,
  },
};

const ROWS = [
  {
    id: "c-1",
    name: "Spa Ceylon Ayurveda International (Pvt) Ltd — flagship store",
    instagram_handle: "https://www.instagram.com/spaceylonofficial",
    tiktok_handle: "https://www.tiktok.com/@spaceylonofficial",
    facebook_url: "https://www.facebook.com/SpaCeylonAyurveda?ref=very-long-tracking-parameter",
    youtube_url: "https://www.youtube.com/@SpaCeylonAyurvedaWellness",
    website_domain: "spaceylon.com",
    search_keywords: ["spa ceylon gift set", "ayurveda skincare"],
    active: 1,
  },
  {
    id: "c-2",
    name: "Janet",
    instagram_handle: "https://www.instagram.com/janetsrilanka",
    tiktok_handle: "https://www.tiktok.com/@janetsrilanka",
    facebook_url: "https://www.facebook.com/JanetSriLanka",
    youtube_url: "https://www.youtube.com/@janetsrilanka",
    website_domain: "janet.lk",
    search_keywords: [],
    active: 1,
  },
  {
    id: "c-3",
    name: "Blushme",
    instagram_handle: "https://www.instagram.com/blushme.lk",
    tiktok_handle: "https://www.tiktok.com/@blushme.lk",
    facebook_url: "https://www.facebook.com/blushme.lk",
    youtube_url: "",
    website_domain: "blushme.lk",
    search_keywords: [],
    active: 0,
  },
];

const OWN_ROW = {
  id: "own-1",
  name: "Cosmetics.lk",
  instagram_handle: "https://www.instagram.com/cosmetics.lk",
  tiktok_handle: "https://www.tiktok.com/@cosmetics.lk",
  facebook_url: "https://www.facebook.com/cosmeticslk",
  youtube_url: "https://www.youtube.com/@cosmeticslk",
  website_domain: "cosmetics.lk",
  search_keywords: [],
  active: 1,
  is_own: true,
};

const TABS = [
  { id: "brand", label: "Brand Safety Rules" },
  { id: "platforms", label: "Platform Thresholds" },
  { id: "integrations", label: "API Keys & Secrets" },
  { id: "cost", label: "Cost & Budget Guardrails" },
];

const VIEWPORTS = [
  { width: 1366, height: 900 },
  { width: 1918, height: 1080 },
  { width: 390, height: 844 },
];

async function openSettings(page, { perVideo = [] } = {}) {
  await page.route(/\/api\/settings(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(SETTINGS) }));
  await page.route(/\/api\/settings\/competitors(\?.*)?$/, (route) => {
    const scope = new URL(route.request().url()).searchParams.get("scope");
    route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify(scope === "own" ? [OWN_ROW] : ROWS),
    });
  });
  await page.route(/\/api\/settings\/costs(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ todayTotalUsd: 0.12, monthTotalUsd: 1.4, dailyBudgetUsd: 20, remainingUsd: 19.88, budgetReached: false, perVideo, total: 0, rows: [] }) }));
  await page.addInitScript(() => { window.__qc_admin_unlocked = true; });
  await page.goto("/settings");
  await expect(page.getByRole("button", { name: /Cost & Budget Guardrails/i })).toBeVisible();
}

async function noPageOverflow(page, label) {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(overflow.scrollWidth, `${label} overflows horizontally`).toBeLessThanOrEqual(overflow.clientWidth + 1);
}

test.describe("P19 settings layout", () => {
  test("every tab fits 390, 1366 and 1918 and the table scrolls inside its card", async ({ page }) => {
    await openSettings(page);
    for (const tab of TABS) {
      await page.getByRole("button", { name: new RegExp(tab.label, "i") }).click();
      for (const viewport of VIEWPORTS) {
        await page.setViewportSize(viewport);
        await page.waitForTimeout(80);
        await noPageOverflow(page, `${tab.label} ${viewport.width}`);
        await page.screenshot({
          path: `test-results/screens/p19/settings-${tab.id}-${viewport.width}x${viewport.height}.png`,
          animations: "disabled",
        });
      }
    }

    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: /API Keys & Secrets/i }).click();
    const scroll = page.getByTestId("competitor-table-scroll");
    await expect(scroll).toBeVisible();
    const sizes = await scroll.evaluate((node) => ({
      scrollWidth: node.scrollWidth,
      clientWidth: node.clientWidth,
    }));
    expect(sizes.scrollWidth).toBeGreaterThan(sizes.clientWidth);
    // Each row still has an accessible name for every field.
    await expect(page.getByLabel(/Janet Instagram link/i)).toBeVisible();
    await expect(page.getByLabel(/Janet active/i)).toBeVisible();
  });

  test("model routing shows the real values read-only and the ceiling says Not enforced", async ({ page }) => {
    await openSettings(page);
    await page.getByRole("button", { name: /Cost & Budget Guardrails/i }).click();

    await page.setViewportSize({ width: 1366, height: 900 });
    await expect(page.getByTestId("settings-vision-model")).toHaveText("gemini-3.1-pro-preview");
    await expect(page.getByTestId("settings-transcribe-model")).toHaveText("gemini-2.5-flash");
    await expect(page.getByTestId("monthly-budget-status")).toHaveText("Not enforced");

    const body = await page.locator("body").innerText();
    expect(body).not.toContain("Tier 1");
    expect(body).not.toContain("Round-robin");
    expect(body).not.toContain("EC2");
    expect(body).toContain("Not enforced");
    // No dropdown can show a model that is not the real one.
    await expect(page.locator("select").filter({ hasText: "gemini-1.5-pro" })).toHaveCount(0);

    for (const viewport of VIEWPORTS) {
      await page.setViewportSize(viewport);
      await page.waitForTimeout(80);
      await page.screenshot({
        path: `test-results/screens/p19/settings-cost-${viewport.width}x${viewport.height}.png`,
        animations: "disabled",
      });
    }
  });

  test("the per-video cost table dedupes the UUID and keeps its columns unwrapped", async ({ page }) => {
    const LONG = "08fecbc8-d130-4c2a-9c4e-2f2b7c8f2914_jade_roller_long_unbroken_name.mp4";
    await openSettings(page, {
      perVideo: [
        { jobId: "12345678-abcd-0000-0000-000000000000", filename: LONG, calls: 7, costUsd: 0.5261 },
        { jobId: "unattributed", filename: "unattributed", calls: 2, costUsd: 0.1234 },
      ],
    });
    await page.getByRole("button", { name: /Cost & Budget Guardrails/i }).click();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(80);

    const videoCells = page.locator("td:first-child", { hasText: /jade_roller|unattributed/ });
    await expect(videoCells.first()).toBeVisible();
    // 6a: the stored UUID prefix is never shown, and the clean name is the title.
    const cells = await videoCells.evaluateAll((nodes) =>
      nodes.map((node) => ({ text: node.textContent.trim(), title: node.getAttribute("title") })),
    );
    for (const cell of cells) {
      expect(cell.text).not.toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-/i);
    }
    expect(cells[0].text).toBe("jade_roller_long_unbroken_name.mp4");
    expect(cells[0].title).toBe("jade_roller_long_unbroken_name.mp4");
    // Display-only: a stored value with no prefix is left alone.
    expect(cells[1].text).toBe("unattributed");

    // 6b: the cost and calls values are one line each at the narrowest width.
    const numeric = await page.evaluate(() =>
      [...document.querySelectorAll("table tr td")]
        .filter((td) => /^\$?\d+(\.\d+)?$/.test(td.textContent.trim()))
        .map((td) => {
          const style = getComputedStyle(td);
          const line = parseFloat(style.fontSize) * 1.5;
          return { text: td.textContent.trim(), height: td.getBoundingClientRect().height, line };
        }),
    );
    expect(numeric.length).toBeGreaterThan(0);
    for (const cell of numeric) {
      expect(cell.height, `${cell.text} wrapped onto two lines`).toBeLessThan(cell.line * 2);
    }
    // The table scrolls inside its own box instead of widening the page.
    await noPageOverflow(page, "cost table at 390");

    for (const viewport of VIEWPORTS) {
      await page.setViewportSize(viewport);
      await page.waitForTimeout(80);
      await page.screenshot({
        path: `test-results/screens/p19/settings-cost-table-${viewport.width}x${viewport.height}.png`,
        animations: "disabled",
      });
    }
  });

  test("P22 the Brand tab and the Our brands + Tracked table never widen the page", async ({ page }) => {
    await openSettings(page);
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize(viewport);
      await page.waitForTimeout(80);
      await noPageOverflow(page, `Brand tab ${viewport.width}`);
    }

    await page.getByRole("button", { name: /API Keys & Secrets/i }).click();
    await expect(page.getByTestId("own-brands-block")).toBeVisible();
    await expect(page.getByTestId("competitor-table-scroll")).toBeVisible();
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize(viewport);
      await page.waitForTimeout(80);
      await noPageOverflow(page, `Our brands ${viewport.width}`);
      await page.getByTestId("own-brands-block").scrollIntoViewIfNeeded();
      await page.screenshot({
        path: `test-results/screens/p22/settings-our-brands-${viewport.width}x${viewport.height}.png`,
        animations: "disabled",
      });
    }
  });
});

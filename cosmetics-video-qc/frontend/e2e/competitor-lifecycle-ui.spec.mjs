/**
 * Settings > Tracked Competitors: the visibility switches and the delete confirmation.
 *
 * The API is mocked (like tracked-competitors-p24); the page runs its normal code. Covers
 * the switch chips, the autosave body they send, the delete dialog (ready / empty /
 * unsaved / error states) and layout at 1440, 820 and 390 px. Screenshots go to
 * test-results/screens/competitor-lifecycle/ for review.
 */
import { test, expect } from "@playwright/test";
import { watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { shot } from "./support/shots.mjs";

const STEP = "competitor-lifecycle";
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 820, height: 1100 },
  { width: 390, height: 844 },
];

const SETTINGS = {
  brand: { prohibitedClaims: "cure", mandatoryCta: "Shop", transformationDisclaimer: "Results vary." },
  platforms: { hookWindowSec: 3, minSceneChanges: 2, targetLufs: "-14.0 LUFS", voiceMusicHeadroom: "+6.0 dB", tiktokMaxDuration: "60s max", reelsMaxDuration: "90s max", shortsMaxDuration: "60s max" },
  cost: { dailySpendCap: 20, monthlyBudgetCeiling: 50, primaryVisionModel: "g", transcriptionProvider: "t", fallbackPolicy: "Single key" },
  modelRouting: { visionModel: "g", transcribeModel: "t", fallbackPolicy: "Single key", monthlyBudgetEnforced: false },
};

const UUID_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const UUID_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const brand = (overrides = {}) => ({
  id: UUID_A,
  name: "Spa Ceylon",
  instagram_handle: "https://www.instagram.com/spaceylon",
  tiktok_handle: "https://www.tiktok.com/@spaceylonofficial",
  facebook_url: "",
  youtube_url: "",
  website_domain: "lk.spaceylon.com",
  search_keywords: [],
  active: 1,
  is_own: false,
  is_direct: true,
  show_social: true,
  show_ads: true,
  show_product_intel: true,
  ...overrides,
});

async function openSettings(page, { brands = [brand()], impact } = {}) {
  const state = { brands: brands.map((row) => ({ ...row })), posts: [], deletes: [], impactCalls: [] };
  // The header's system badge and the Costs tab call these; mock them so a failed
  // unrelated request never hides a real finding.
  await page.route("**/api/health/detail", (route) => route.fulfill({
    status: 200, contentType: "application/json",
    body: JSON.stringify({ version: 1, status: "ok", reason: "ok", worker: "online", deployPaused: false, heartbeatFreshness: "fresh", timestamp: "2026-12-15T06:00:00.000Z", onDemandWorker: false, queue: { analysisQueued: 0, analysisRunning: 0, scraperQueued: 0, scraperRunning: 0, oldestQueuedAt: null, queuedAgeSec: 0 }, displayState: "ok" }),
  }));
  await page.route(/\/api\/settings$/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(SETTINGS) }));
  await page.route(/\/api\/settings\/costs(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ todayTotalUsd: 0, monthTotalUsd: 0, dailyBudgetUsd: 20, remainingUsd: 20, budgetReached: false, perVideo: [], total: 0, rows: [] }) }));
  await page.route(/\/api\/settings\/competitors\/[0-9a-f-]{36}\/impact$/, (route) => {
    const id = route.request().url().match(/competitors\/([0-9a-f-]{36})\/impact/)[1];
    state.impactCalls.push(id);
    if (impact === "error") return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "database unavailable" }) });
    if (impact === "unsaved") return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "Competitor not found" }) });
    const counts = impact === "empty"
      ? { posts: 0, ads: 0, account_snapshots: 0, kpi_metrics: 0, stores: 0, store_offers: 0 }
      : { posts: 412, ads: 38, account_snapshots: 9, kpi_metrics: 0, stores: 1, store_offers: 1207 };
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ name: "Spa Ceylon", isOwn: false, domains: ["lk.spaceylon.com"], platformRows: 2, counts }) });
  });
  await page.route(/\/api\/settings\/competitors\/[0-9a-f-]{36}$/, (route) => {
    if (route.request().method() === "DELETE") {
      const id = route.request().url().split("/").pop();
      state.deletes.push(id);
      state.brands = state.brands.filter((row) => row.id !== id);
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, id, counts: { posts: 412 } }) });
    }
    return route.continue();
  });
  await page.route(/\/api\/settings\/competitors(\?.*)?$/, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.searchParams.get("scope") === "own") return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    if (request.method() === "POST") {
      const body = request.postDataJSON();
      state.posts.push(body);
      const rows = Array.isArray(body) ? body : (body?.competitors || []);
      for (const row of rows) {
        const existing = state.brands.find((entry) => entry.name.toLowerCase() === String(row.name).toLowerCase());
        if (existing) Object.assign(existing, row);
      }
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, scope: "tracked", rowsWritten: 2, saved: rows.length }) });
    }
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(state.brands.filter((row) => !row.is_own)) });
  });
  await page.addInitScript(() => { window.__qc_admin_unlocked = true; });
  await page.goto("/settings");
  await page.getByRole("button", { name: /API Keys & Secrets/i }).click();
  await expect(page.getByTestId("competitor-row").first()).toBeVisible();
  return state;
}

test.describe("Competitor switches", () => {
  test("every chip renders, reflects the stored value and saves its own field", async ({ page }) => {
    const errors = watchErrors(page);
    const state = await openSettings(page, { brands: [brand({ is_direct: false, show_ads: false })] });
    await expect(page.getByTestId("competitor-switch-nondirect-0")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("competitor-switch-social-0")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("competitor-switch-ads-0")).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("competitor-switch-pi-0")).toHaveAttribute("aria-pressed", "true");

    await page.getByTestId("competitor-switch-social-0").click();
    await expect.poll(() => state.posts.length, { timeout: 5000 }).toBeGreaterThan(0);
    const sent = state.posts.at(-1);
    const row = (Array.isArray(sent) ? sent : sent.competitors)[0];
    expect(row.show_social).toBe(false);
    expect(row.is_direct).toBe(false);
    expect(row.show_ads).toBe(false);
    expect(row.show_product_intel).toBe(true);
    await assertNoErrors(errors, "settings");
  });

  test("turning Non-direct off makes the competitor direct again", async ({ page }) => {
    const state = await openSettings(page, { brands: [brand({ is_direct: false })] });
    await page.getByTestId("competitor-switch-nondirect-0").click();
    await expect.poll(() => state.posts.length, { timeout: 5000 }).toBeGreaterThan(0);
    const sent = state.posts.at(-1);
    expect((Array.isArray(sent) ? sent : sent.competitors)[0].is_direct).toBe(true);
    await expect(page.getByTestId("competitor-switch-nondirect-0")).toHaveAttribute("aria-pressed", "false");
  });

  test("a row saved before migration 072 shows direct and all sections on", async ({ page }) => {
    const bare = brand();
    for (const key of ["is_direct", "show_social", "show_ads", "show_product_intel"]) delete bare[key];
    await openSettings(page, { brands: [bare] });
    await expect(page.getByTestId("competitor-switch-nondirect-0")).toHaveAttribute("aria-pressed", "false");
    for (const short of ["social", "ads", "pi"]) {
      await expect(page.getByTestId(`competitor-switch-${short}-0`)).toHaveAttribute("aria-pressed", "true");
    }
  });
});

test.describe("Row dimming", () => {
  test("a row dims when Non-direct is on or every platform is off, not when one platform is off", async ({ page }) => {
    const errors = watchErrors(page);
    const brands = [
      brand({ id: UUID_A, name: "Alpha", website_domain: "alpha.lk", any_active: 1 }),
      brand({ id: UUID_B, name: "Bravo", website_domain: "bravo.lk", is_direct: false, any_active: 1 }),
      brand({ id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", name: "Charlie", website_domain: "charlie.lk", active: 0, any_active: 0 }),
      brand({ id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", name: "Delta", website_domain: "delta.lk", active: 0, any_active: 1 }),
    ];
    await openSettings(page, { brands });
    const opacity = (index) => page.getByTestId("competitor-row").nth(index).locator('[role="row"]').first();
    await expect(opacity(0)).toHaveCSS("opacity", "1");
    await expect(opacity(1)).toHaveCSS("opacity", "0.5");
    await expect(opacity(2)).toHaveCSS("opacity", "0.5");
    // One platform off (Delta) does not dim the brand.
    await expect(opacity(3)).toHaveCSS("opacity", "1");
    // Pressing Non-direct dims the row at once.
    await page.getByTestId("competitor-switch-nondirect-0").click();
    await expect(opacity(0)).toHaveCSS("opacity", "0.5");
    await page.getByTestId("competitor-switch-nondirect-0").click();
    await expect(opacity(0)).toHaveCSS("opacity", "1");
    await assertNoErrors(errors);
  });
});

test.describe("Delete confirmation", () => {
  test("the button opens a dialog listing what goes; Cancel deletes nothing", async ({ page }) => {
    const errors = watchErrors(page);
    const state = await openSettings(page);
    await page.getByRole("button", { name: "Delete Spa Ceylon" }).click();
    const dialog = page.getByTestId("competitor-delete-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Delete Spa Ceylon forever?");
    const impact = page.getByTestId("competitor-delete-impact");
    await expect(impact).toContainText("Posts and reels");
    await expect(impact).toContainText("412");
    await expect(impact).toContainText("1,207");
    await expect(impact).not.toContainText("KPI figures"); // zero rows are not listed
    await page.getByTestId("competitor-delete-cancel").click();
    await expect(dialog).toBeHidden();
    expect(state.deletes).toEqual([]);
    await expect(page.getByTestId("competitor-row")).toHaveCount(1);
    await assertNoErrors(errors, "settings");
  });

  test("Delete forever calls the route once and removes the row", async ({ page }) => {
    const state = await openSettings(page);
    await page.getByRole("button", { name: "Delete Spa Ceylon" }).click();
    await expect(page.getByTestId("competitor-delete-impact")).toContainText("412");
    await page.getByTestId("competitor-delete-confirm").click();
    await expect(page.getByTestId("competitor-delete-dialog")).toBeHidden();
    await expect.poll(() => state.deletes).toEqual([UUID_A]);
    await expect(page.getByTestId("competitor-row")).toHaveCount(0);
  });

  test("Escape closes the dialog without deleting", async ({ page }) => {
    const state = await openSettings(page);
    await page.getByRole("button", { name: "Delete Spa Ceylon" }).click();
    await expect(page.getByTestId("competitor-delete-dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("competitor-delete-dialog")).toBeHidden();
    expect(state.deletes).toEqual([]);
  });

  test("empty, unsaved and error states each end in a clear message", async ({ page }) => {
    for (const [impact, text] of [
      ["empty", "No stored posts, ads or store data were found"],
      ["unsaved", "Nothing is saved for this competitor yet"],
      ["error", "Could not list what will be deleted"],
    ]) {
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await openSettings(page, { impact });
      await page.getByRole("button", { name: "Delete Spa Ceylon" }).click();
      await expect(page.getByTestId("competitor-delete-impact")).toContainText(text);
      await expect(page.getByTestId("competitor-delete-confirm")).toBeEnabled();
      await page.getByTestId("competitor-delete-cancel").click();
    }
  });

  test("a blank draft row is removed without a dialog", async ({ page }) => {
    await openSettings(page);
    await page.getByRole("button", { name: /Add Competitor/ }).click();
    await expect(page.getByTestId("competitor-row")).toHaveCount(2);
    await page.getByRole("button", { name: "Delete row 2" }).click();
    await expect(page.getByTestId("competitor-delete-dialog")).toHaveCount(0);
    await expect(page.getByTestId("competitor-row")).toHaveCount(1);
  });
});

test.describe("Layout at 1440, 820 and 390", () => {
  for (const viewport of VIEWPORTS) {
    test(`switches and dialog fit at ${viewport.width}px`, async ({ page }) => {
      const errors = watchErrors(page);
      await page.setViewportSize(viewport);
      await openSettings(page, {
        brands: [
          brand({ is_direct: false }),
          brand({ id: UUID_B, name: "A competitor with a very long brand name that must wrap or clip cleanly", show_ads: false, show_social: false, active: 1 }),
        ],
      });
      await page.getByTestId("competitor-switches-0").scrollIntoViewIfNeeded();
      await shot(page, STEP, "switches");

      // Chips never overflow their row's container or clip outside the viewport.
      const group = page.getByTestId("competitor-switches-1");
      await group.scrollIntoViewIfNeeded();
      const box = await group.boundingBox();
      expect(box.width).toBeGreaterThan(100);
      const scroller = page.getByTestId("competitor-table-scroll");
      const overflow = await scroller.evaluate((el) => ({ scrollW: el.scrollWidth, clientW: el.clientWidth }));
      // The table scrolls inside its own container; the PAGE must not scroll sideways.
      const pageOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(pageOverflow).toBeLessThanOrEqual(1);
      expect(overflow.scrollW).toBeGreaterThanOrEqual(overflow.clientW);

      await page.getByRole("button", { name: "Delete Spa Ceylon" }).click();
      const dialog = page.getByTestId("competitor-delete-dialog");
      await expect(page.getByTestId("competitor-delete-impact")).toContainText("412");
      await shot(page, STEP, "delete-dialog");
      const panel = dialog.locator(".glass-panel");
      const panelBox = await panel.boundingBox();
      expect(panelBox.x).toBeGreaterThanOrEqual(0);
      expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(viewport.width + 1);
      expect(panelBox.y + panelBox.height).toBeLessThanOrEqual(viewport.height + 1);
      await assertNoErrors(errors, "settings");
    });
  }
});

/**
 * P24 — Settings > Tracked Competitors.
 *
 * Live-shaped fixtures: the API returns one brand per name (P24 GET), including a brand
 * whose server id changes after a save. The mock POST behaves like the route: rowsWritten
 * counts platform rows, a change deactivates the old link.
 */
import { test, expect } from "@playwright/test";

const SETTINGS = {
  brand: { prohibitedClaims: "cure", mandatoryCta: "Shop", transformationDisclaimer: "Results vary." },
  platforms: { hookWindowSec: 3, minSceneChanges: 2, targetLufs: "-14.0 LUFS", voiceMusicHeadroom: "+6.0 dB", tiktokMaxDuration: "60s max", reelsMaxDuration: "90s max", shortsMaxDuration: "60s max" },
  cost: { dailySpendCap: 20, monthlyBudgetCeiling: 50, primaryVisionModel: "g", transcriptionProvider: "t", fallbackPolicy: "Single key" },
  modelRouting: { visionModel: "g", transcribeModel: "t", fallbackPolicy: "Single key", monthlyBudgetEnforced: false },
};

const brand = (overrides = {}) => ({
  id: "old-1",
  name: "Janet",
  instagram_handle: "https://www.instagram.com/janetsrilanka",
  tiktok_handle: "https://www.tiktok.com/@janetsrilanka",
  facebook_url: "https://www.facebook.com/JanetSriLanka",
  youtube_url: "https://www.youtube.com/@janetsrilanka",
  website_domain: "janet.lk",
  search_keywords: [],
  active: 1,
  is_own: false,
  ...overrides,
});

async function openSettings(page, initial = [brand()], own = []) {
  const state = { brands: initial.map((row) => ({ ...row })), posts: [], ownPosts: [], seq: 0 };
  await page.route(/\/api\/settings$/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(SETTINGS) }));
  await page.route(/\/api\/settings\/costs(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ todayTotalUsd: 0, monthTotalUsd: 0, dailyBudgetUsd: 20, remainingUsd: 20, budgetReached: false, perVideo: [], total: 0, rows: [] }) }));
  await page.route(/\/api\/settings\/competitors(\?.*)?$/, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.searchParams.get("scope") === "own") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(own) });
    }
    if (request.method() === "POST" && request.postDataJSON()?.scope === "own") {
      state.ownPosts.push(request.postDataJSON());
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, scope: "own" }) });
    }
    if (request.method() === "POST") {
      const body = request.postDataJSON();
      state.posts.push(body);
      const rows = Array.isArray(body) ? body : (body?.competitors || []);
      let written = 0;
      for (const row of rows) {
        const links = [row.instagram_handle, row.tiktok_handle, row.facebook_url, row.youtube_url]
          .filter((value) => String(value || "").trim());
        if (!links.length) continue;
        written += links.length;
        const name = String(row.name || "").trim();
        if (!name) continue;
        const existing = state.brands.find((entry) => entry.name.toLowerCase() === name.toLowerCase());
        state.seq += 1;
        const next = {
          ...(existing || {}),
          ...row,
          id: `server-${state.seq}`,
          name,
          is_own: false,
        };
        if (existing) Object.assign(existing, next);
        else state.brands.push(next);
      }
      return route.fulfill({
        status: 200, contentType: "application/json",
        body: JSON.stringify({ success: true, scope: "tracked", rowsWritten: written, saved: rows.length }),
      });
    }
    const scoped = state.brands.filter((row) => (row.is_own === true) === false);
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(scoped) });
  });
  await page.addInitScript(() => { window.__qc_admin_unlocked = true; });
  await page.goto("/settings");
  await page.getByRole("button", { name: /API Keys & Secrets/i }).click();
  if (initial.length) await expect(page.getByTestId("competitor-row").first()).toBeVisible();
  return state;
}

async function reload(page) {
  await page.reload();
  await page.getByRole("button", { name: /API Keys & Secrets/i }).click();
  await expect(page.getByTestId("competitor-row").first()).toBeVisible();
}

test.describe("P24 Tracked Competitors", () => {
  test("toggle off/on persists across a refetch and a reload", async ({ page }) => {
    const state = await openSettings(page);
    const toggle = page.getByRole("button", { name: "Janet active" });
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await toggle.click();
    await expect.poll(() => state.posts.length).toBeGreaterThan(0);
    await page.waitForTimeout(900);
    await expect(page.getByRole("button", { name: "Janet active" })).toHaveAttribute("aria-pressed", "false");
    await reload(page);
    await expect(page.getByRole("button", { name: "Janet active" })).toHaveAttribute("aria-pressed", "false");
    await page.getByRole("button", { name: "Janet active" }).click();
    await page.waitForTimeout(1100);
    await reload(page);
    await expect(page.getByRole("button", { name: "Janet active" })).toHaveAttribute("aria-pressed", "true");
  });

  test("a server id change after save keeps one row and the input focus", async ({ page }) => {
    await openSettings(page);
    const instagram = page.getByLabel("Janet Instagram link");
    await instagram.click();
    await instagram.fill("https://www.instagram.com/janet.new");
    await expect(instagram).toBeFocused();
    await expect(page.getByTestId("competitor-row")).toHaveCount(1);
    await page.waitForTimeout(1400); // debounce + save + refresh
    await expect(page.getByTestId("competitor-row")).toHaveCount(1);
    await expect(page.getByLabel("Janet Instagram link")).toBeFocused();
    await expect(page.getByLabel("Janet Instagram link")).toHaveValue("https://www.instagram.com/janet.new");
  });

  test("adding a brand with links saves it and it survives a reload", async ({ page }) => {
    await openSettings(page, []);
    await page.getByRole("button", { name: /Add Competitor/i }).click();
    const name = page.getByLabel("Row 1 name");
    await name.fill("Cosmetics.lk");
    await page.getByLabel("Cosmetics.lk Instagram link").fill("https://www.instagram.com/cosmetics.lk");
    await expect.poll(() => page.getByTestId("competitor-row-status").count()).toBeGreaterThan(0);
    await page.waitForTimeout(1400);
    await reload(page);
    await expect(page.getByLabel("Cosmetics.lk name")).toHaveValue("Cosmetics.lk");
    await expect(page.getByLabel("Cosmetics.lk Instagram link")).toHaveValue("https://www.instagram.com/cosmetics.lk");
  });

  test("a name with no links is not reported as Saved", async ({ page }) => {
    await openSettings(page, []);
    await page.getByRole("button", { name: /Add Competitor/i }).click();
    await page.getByLabel("Row 1 name").fill("No Links Ltd");
    await expect(page.getByTestId("competitor-row-status")).toContainText("add a website or at least one platform link");
    for (const [width, height] of [[1440, 900], [820, 1180], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await page.getByTestId("competitor-row-status").scrollIntoViewIfNeeded();
      await page.screenshot({ path: `test-results/screens/competitor-clear-links/no-links-${width}.png` });
    }
  });

  test("clearing a link sends it as an explicit removal", async ({ page }) => {
    const state = await openSettings(page);
    await page.getByLabel("Janet TikTok link").fill("");
    await expect.poll(() => state.posts.at(-1)?.[0]?.cleared).toEqual(["tiktok_handle"]);
    expect(state.posts.at(-1)[0].tiktok_handle).toBe("");
  });

  test("an ordinary edit sends no removals", async ({ page }) => {
    const state = await openSettings(page);
    await page.getByLabel("Janet Instagram link").fill("https://www.instagram.com/janet.other");
    await expect.poll(() => state.posts.length).toBeGreaterThan(0);
    expect(state.posts.at(-1)[0].cleared ?? []).toEqual([]);
  });

  test("clearing a link on Our brands sends it as an explicit removal", async ({ page }) => {
    const state = await openSettings(page, [brand()], [brand({ id: "own-1", name: "Ours", is_own: true })]);
    await page.getByLabel("Own brand 1 Facebook link").fill("");
    await page.getByRole("button", { name: "Save our brands" }).click();
    await expect.poll(() => state.ownPosts.at(-1)?.competitors?.[0]?.cleared).toEqual(["facebook_url"]);
  });

  test("an existing name is refused and the existing row is focused", async ({ page }) => {
    await openSettings(page, [brand(), brand({ id: "old-2", name: "Blushme", instagram_handle: "https://www.instagram.com/blushme.lk" })]);
    const janetName = page.getByLabel("Janet name");
    await janetName.fill("Blushme");
    await expect(page.getByTestId("competitor-row-status").filter({ hasText: "Blushme already exists" })).toBeVisible();
    await expect(page.getByLabel("Blushme name")).toBeFocused();
    await expect(page.getByTestId("competitor-row")).toHaveCount(2);
  });
});

/**
 * P20 — Settings > Our brands.
 *
 * The two blocks are mocked separately: `?scope=own` returns own brands, the bare route
 * returns tracked competitors. The save is captured so the test proves scope + admin key
 * and that only own rows are sent.
 */
import { test, expect } from "@playwright/test";

const SETTINGS = {
  brand: { prohibitedClaims: "cure", mandatoryCta: "Shop", transformationDisclaimer: "Results vary." },
  platforms: { hookWindowSec: 3, minSceneChanges: 2, targetLufs: "-14.0 LUFS", voiceMusicHeadroom: "+6.0 dB", tiktokMaxDuration: "60s max", reelsMaxDuration: "90s max", shortsMaxDuration: "60s max" },
  cost: { dailySpendCap: 20, monthlyBudgetCeiling: 50, primaryVisionModel: "gemini-3.1-pro-preview", transcriptionProvider: "gemini-2.5-flash", fallbackPolicy: "Single key" },
  modelRouting: { visionModel: "gemini-3.1-pro-preview", transcribeModel: "gemini-2.5-flash", fallbackPolicy: "Single key", monthlyBudgetEnforced: false },
};

const TRACKED = [{
  id: "t-1", name: "Spa Ceylon", instagram_handle: "https://www.instagram.com/spaceylonofficial",
  tiktok_handle: "https://www.tiktok.com/@spaceylonofficial", facebook_url: "https://www.facebook.com/SpaCeylonAyurveda",
  youtube_url: "https://www.youtube.com/@SpaCeylonAyurvedaWellness", website_domain: "spaceylon.com",
  search_keywords: [], active: 1, is_own: false,
}];

const OWN = [{
  id: "o-1", name: "Cosmetics.lk", instagram_handle: "https://www.instagram.com/cosmetics.lk",
  tiktok_handle: "https://www.tiktok.com/@cosmetics.lk", facebook_url: "", youtube_url: "",
  website_domain: "cosmetics.lk", search_keywords: [], active: 1, is_own: true,
}];

async function openSettings(page, ownRows = OWN) {
  const posts = [];
  await page.route(/\/api\/settings$/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(SETTINGS) }));
  await page.route(/\/api\/settings\/costs(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ todayTotalUsd: 0, monthTotalUsd: 0, dailyBudgetUsd: 20, remainingUsd: 20, budgetReached: false, perVideo: [], total: 0, rows: [] }) }));
  await page.route(/\/api\/settings\/competitors(\?.*)?$/, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "POST") {
      posts.push({ body: request.postDataJSON(), adminKey: request.headers()["x-admin-key"] || null });
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, scope: "own", saved: 1 }) });
    }
    const scope = url.searchParams.get("scope");
    return route.fulfill({
      status: 200, contentType: "application/json",
      body: JSON.stringify(scope === "own" ? ownRows : TRACKED),
    });
  });
  await page.addInitScript(() => { window.__qc_admin_unlocked = true; });
  await page.goto("/settings");
  await page.getByRole("button", { name: /API Keys & Secrets/i }).click();
  await expect(page.getByTestId("own-brands-block")).toBeVisible();
  return posts;
}

test.describe("P20 Our brands", () => {
  test("saves one own brand with scope=own and an admin key, leaving tracked untouched", async ({ page }) => {
    const posts = await openSettings(page, []);

    await expect(page.getByTestId("own-empty")).toBeVisible();
    await page.getByTestId("own-add").click();
    await page.getByTestId("own-name-0").fill("Cosmetics.lk");
    await page.getByTestId("own-instagram-0").fill("@cosmetics.lk");
    await page.getByTestId("own-tiktok-0").fill("tiktok.com/@cosmetics.lk");
    await page.getByTestId("own-facebook-0").fill("facebook.com/cosmeticslk");
    await page.getByTestId("own-youtube-0").fill("@cosmeticslk");
    await page.getByTestId("own-website-0").fill("cosmetics.lk");

    const own = page.getByTestId("own-brands-block");
    await own.getByTestId("admin-key-input").fill("test-admin");
    await own.getByTestId("admin-key-unlock").click();
    await page.getByTestId("own-save").click();
    await expect(page.getByTestId("own-notice")).toHaveText("Our brands saved");

    expect(posts).toHaveLength(1);
    expect(posts[0].adminKey).toBe("test-admin");
    expect(posts[0].body.scope).toBe("own");
    expect(posts[0].body.competitors.map((row) => row.name)).toEqual(["Cosmetics.lk"]);
    expect(posts[0].body.competitors.some((row) => row.name === "Spa Ceylon")).toBe(false);

    // The tracked block still shows only the tracked row.
    await expect(page.locator('input[value="Spa Ceylon"]')).toBeVisible();
  });

  test("shows the existing own brand and caps the block at two", async ({ page }) => {
    await openSettings(page, OWN);
    await expect(page.getByTestId("own-name-0")).toHaveValue("Cosmetics.lk");
    await expect(page.getByTestId("own-instagram-0")).toHaveValue("https://www.instagram.com/cosmetics.lk");
    await page.getByTestId("own-add").click();
    await expect(page.getByTestId("own-brand-1")).toBeVisible();
    await expect(page.getByTestId("own-add")).toBeDisabled();
  });

  test("screenshots of the block at 1366, 1918 and 390", async ({ page }) => {
    await openSettings(page, OWN);
    for (const viewport of [{ width: 1366, height: 900 }, { width: 1918, height: 1080 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.waitForTimeout(80);
      await page.screenshot({
        path: `test-results/screens/p20/own-brands-${viewport.width}x${viewport.height}.png`,
        animations: "disabled",
      });
    }
  });
});

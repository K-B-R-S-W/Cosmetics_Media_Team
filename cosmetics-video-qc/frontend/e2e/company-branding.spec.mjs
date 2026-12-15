/**
 * Company branding. With no NEXT_PUBLIC_BRAND_* env the app must look like Cosmetics.lk;
 * run with that env set (see docs/second-company.md) it must show the other company.
 * The same assertions cover both runs. Screenshots go to test-results/screens/branding/.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks } from "./support/mockApi.mjs";
import { shot } from "./support/shots.mjs";

const NAME = process.env.NEXT_PUBLIC_BRAND_NAME || "Cosmetics.lk";
const ACCENT = (process.env.NEXT_PUBLIC_BRAND_COLOR || "#f43f5e").toLowerCase();
const TAG = NAME.toLowerCase().replace(/[^a-z]+/g, "-");
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 820, height: 1100 },
  { width: 390, height: 844 },
];
const PAGES = [
  ["dashboard", "/"],
  ["analyzer", "/analyzer"],
  ["competitors", "/competitors"],
  ["product-intel", "/product-intel"],
  ["settings", "/settings"],
];

for (const viewport of VIEWPORTS) {
  for (const [name, path] of PAGES) {
    test(`${name} shows ${NAME} at ${viewport.width}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await installApiMocks(page);
      await page.goto(path);
      await expect(page).toHaveTitle(`${NAME} | Video Analyzer & Content Intelligence`);
      await expect(page.locator(".sidebar h2").first()).toHaveText(NAME);
      const accent = await page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue("--accent-pink").trim().toLowerCase());
      expect(accent).toBe(ACCENT);
      const logoOk = await page.locator(".sidebar img").first()
        .evaluate((img) => img.complete && img.naturalWidth > 0);
      expect(logoOk).toBe(true);
      await page.waitForTimeout(700);
      await shot(page, "branding", `${TAG}-${name}`);
    });
  }
}

test.describe("signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  test(`login shows ${NAME}`, async ({ page }) => {
    await page.goto("/login");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(NAME);
    await shot(page, "branding", `${TAG}-login`);
  });
});

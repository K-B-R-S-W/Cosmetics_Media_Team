/**
 * P4.2 STEP 3 — one shared competitor picker.
 *
 * Before the fix the right-hand picker listed 16 rows for 14 brands, so ticking a
 * duplicated brand turned "All competitors" into "15 of 16 competitors" (the evidence is
 * in the commit message). These tests assert the single picker: no duplicate names, the
 * count per brand, search, tick, Select all / Clear, Esc, outside click, the ads filter,
 * the Check button label, keyboard use and a 390px viewport that does not overflow.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { shot } from "./support/shots.mjs";

async function openAdsTab(page) {
  await installApiMocks(page);
  await page.goto("/competitors");
  await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
  await expect(page.getByText(/ACTIVE CAMPAIGNS/i)).toBeVisible();
}

const trigger = (page) => page.getByRole("button", { name: /^Competitors:/i });

test.describe("the competitor picker", () => {
  test("there is exactly one picker and no duplicate brand", async ({ page }) => {
    const errors = watchErrors(page);
    await openAdsTab(page);
    await expect(trigger(page)).toHaveCount(1);
    await expect(page.getByRole("button", { name: /Competitors to check/i })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Filter ads by competitor/i })).toHaveCount(0);

    await trigger(page).click();
    const names = await page.getByRole("option").evaluateAll((nodes) => nodes.map((node) => node.dataset.name));
    expect(new Set(names).size).toBe(names.length);
    expect(names.length).toBe(14);
    await shot(page, "step3", "picker-open");
    // The expired fixture image is a deliberate 404; anything else fails.
    await assertNoErrors(errors.filter((message) => !/status of 404/i.test(message)));
  });

  test("the ads-per-competitor range reaches 30 and the estimate follows", async ({ page }) => {
    await openAdsTab(page);
    await page.getByRole("button", { name: /^Check progress/ }).click();
    await expect(page.getByRole("heading", { name: /Run a progress check/i })).toBeVisible();
    const slider = page.getByRole("slider", { name: "Ads per competitor" });
    await expect(slider).toHaveAttribute("max", "30");
    await slider.fill("30");
    await expect(page.getByText(/max\(30, 30\)/)).toBeVisible();
    await expect(page.getByText(/\$\d/).first()).toBeVisible();
  });

  test("the open picker stays inside the window on a short screen", async ({ page }) => {
    for (const viewport of [{ width: 1440, height: 700 }, { width: 820, height: 600 }, { width: 390, height: 640 }]) {
      await page.setViewportSize(viewport);
      await installApiMocks(page);
      await page.goto("/competitors");
      await trigger(page).click();
      const box = await page.getByRole("listbox").boundingBox();
      expect(box.y + box.height, `${viewport.width}x${viewport.height} popover bottom`).toBeLessThanOrEqual(viewport.height + 1);
      await shot(page, "step3", `picker-short-${viewport.width}`);
    }
  });

  test("a tick removes exactly one brand and updates the Check button", async ({ page }) => {
    await openAdsTab(page);
    await expect(page.getByRole("button", { name: "Check progress (all 14)" })).toBeVisible();
    await trigger(page).click();
    await page.getByRole("option", { name: /^Spa Ceylon/ }).click();
    await expect(trigger(page)).toHaveAttribute("aria-label", "Competitors: 13 of 14 competitors");
    await expect(page.getByRole("button", { name: "Check progress (13)" })).toBeVisible();
    await shot(page, "step3", "picker-after-one-tick");
  });

  test("Clear then Select all works", async ({ page }) => {
    await openAdsTab(page);
    await trigger(page).click();
    await page.getByRole("button", { name: /^Clear$/ }).click();
    await expect(trigger(page)).toHaveAttribute("aria-label", "Competitors: No competitor selected");
    await expect(page.getByRole("button", { name: "Check progress (none)" })).toBeDisabled();
    await page.getByRole("button", { name: /^Select all$/ }).click();
    await expect(trigger(page)).toHaveAttribute("aria-label", "Competitors: All competitors");
    await expect(page.getByRole("button", { name: "Check progress (all 14)" })).toBeEnabled();
  });

  test("search narrows the list", async ({ page }) => {
    await openAdsTab(page);
    await trigger(page).click();
    await page.getByLabel("Search competitors").fill("jan");
    await expect(page.getByRole("option")).toHaveCount(1);
    await expect(page.getByRole("option")).toHaveAttribute("data-name", "Janet");
    await shot(page, "step3", "picker-search");
    await page.getByLabel("Search competitors").fill("zzz");
    await expect(page.getByText("No competitor matches")).toBeVisible();
  });

  test("the selection filters the ad cards", async ({ page }) => {
    await openAdsTab(page);
    await expect(page.getByTestId("ad-media")).toHaveCount(13);
    await trigger(page).click();
    await page.getByRole("button", { name: /^Clear$/ }).click();
    await page.getByRole("option", { name: /^Janet/ }).click();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("ad-media")).toHaveCount(2);
    await expect(page.getByText("Night routine bundle — limited stock.")).toBeVisible();
    await expect(page.getByText("Turmeric glow serum — festive launch. Shop now at cosmetics.lk.")).toHaveCount(0);
    await shot(page, "step3", "picker-filters-cards");
  });

  test("Esc and a click outside close the popover", async ({ page }) => {
    await openAdsTab(page);
    await trigger(page).click();
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("listbox")).toHaveCount(0);

    await trigger(page).click();
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.getByRole("heading", { name: /Competitor Intelligence/i }).click();
    await expect(page.getByRole("listbox")).toHaveCount(0);
  });

  test("keyboard: Enter opens, arrows move, Enter ticks", async ({ page }) => {
    await openAdsTab(page);
    await trigger(page).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("listbox")).toBeVisible();
    await page.getByRole("option").first().focus();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(trigger(page)).toHaveAttribute("aria-label", "Competitors: 13 of 14 competitors");
  });

  test("390px wide: the popover stays inside the screen", async ({ page }) => {
    await openAdsTab(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await trigger(page).click();
    const box = await page.getByRole("listbox").boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    // 1px tolerance: the page's own fixed 256px sidebar leaves a sub-pixel remainder at
    // 390px (390.48), so the popover must not add any overflow of its own.
    expect(box.x + box.width).toBeLessThanOrEqual(391);
    await shot(page, "step3", "picker-390");
  });
});

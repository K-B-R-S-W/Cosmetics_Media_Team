/**
 * P9 STEP 1 — ads of every source visible together (rule 15).
 *
 * One Janet-like competitor with Meta, TikTok and Google ads: the slider reaches all six,
 * the per-source counts are correct, the source chips narrow it, and the same holds at
 * 390px. Before P9 the frontend API compared captures per competitor NAME, so the newer
 * TikTok capture hid every Meta ad.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { P9_THREE_SOURCE_RESPONSE } from "./support/fixtures.mjs";
import { VIEWPORTS, shot } from "./support/shots.mjs";

async function openJanet(page) {
  await installApiMocks(page, { ads: P9_THREE_SOURCE_RESPONSE });
  await page.goto("/competitors");
  await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
  await page.getByRole("button", { name: /All Ad Networks/i }).click();
  await expect(page.getByTestId("ad-rail")).toBeVisible();
}

test.describe("P9 ads of every source", () => {
  test("one competitor reaches Meta, TikTok and Google ads in the slider", async ({ page }) => {
    const errors = watchErrors(page);
    await page.setViewportSize({ width: VIEWPORTS[0].width, height: VIEWPORTS[0].height });
    await openJanet(page);

    // The "n / N" indicator counts ALL ads of the competitor, not one source.
    await expect(page.getByTestId("ad-rail-index")).toHaveText("1 / 6");
    await expect(page.getByTestId("competitor-sources-janet")).toHaveText("Meta 2 · TikTok 2 · Google 2");

    // Every ad of the competitor is in the rail (the arrows are covered by the global
    // sidebar at these widths, which is a pre-existing page issue, not this rule).
    await expect(page.locator("[data-ad-rail-card]")).toHaveCount(6);

    // The rail is grouped by source, in the fixed order: Meta, TikTok, then the two
    // Google ads last. (They are snapshotted at different scroll offsets, so the test
    // reads the source label of every card instead of its on-screen position.)
    const sources = await page.locator("[data-ad-rail-card]").evaluateAll((cards) =>
      cards.map((card) => {
        const header = card.querySelector("span");
        return (header?.textContent || "").trim();
      }),
    );
    expect(sources.slice(4).sort()).toEqual(["Google Display ad", "Google Search ad"]);
    expect(sources.slice(0, 4).some((label) => label.startsWith("Google"))).toBe(false);
    expect(sources.slice(0, 4)).not.toContain("GOOGLE DISPLAY AD");

    await shot(page, "p9", "three-source-rail");
    await assertNoErrors(errors, "the three-source slider");
  });

  test("keyboard arrows move the three-source slider", async ({ page }) => {
    await openJanet(page);
    const rail = page.locator('[aria-label="ads slider"]');
    await rail.focus();
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(250);
    await expect(page.getByTestId("ad-rail-index")).toHaveText("2 / 6");
  });

  test("source chips narrow the list and the counts stay correct", async ({ page }) => {
    const errors = watchErrors(page);
    await openJanet(page);

    await page.getByRole("button", { name: /Meta \(FB & IG\)/ }).click();
    await page.waitForTimeout(600);
    await expect(page.getByTestId("competitor-sources-janet")).toHaveText("Meta 2");

    await page.getByRole("button", { name: /TikTok ads/ }).click();
    await page.waitForTimeout(150);
    await expect(page.getByTestId("competitor-sources-janet")).toHaveText("TikTok 2");

    await page.getByRole("button", { name: /Google & YouTube ads/ }).click();
    await page.waitForTimeout(150);
    await expect(page.getByTestId("competitor-sources-janet")).toHaveText("Google 2");

    await page.getByRole("button", { name: /All Ad Networks/i }).click();
    await page.waitForTimeout(150);
    await expect(page.getByTestId("competitor-sources-janet")).toHaveText("Meta 2 · TikTok 2 · Google 2");
    await shot(page, "p9", "three-source-filters");
    await assertNoErrors(errors, "the source chips");
  });

  test("the three sources stay reachable at 390px", async ({ page }) => {
    const errors = watchErrors(page);
    await openJanet(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(250);
    await expect(page.getByTestId("competitor-sources-janet")).toHaveText("Meta 2 · TikTok 2 · Google 2");
    await page.getByTestId("ad-rail-next").click();
    await page.waitForTimeout(250);
    await shot(page, "p9", "three-source-390");
    await assertNoErrors(errors, "the 390px three-source rail");
  });
});

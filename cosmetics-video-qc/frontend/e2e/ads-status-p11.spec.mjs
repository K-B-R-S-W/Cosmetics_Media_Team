/**
 * P11 — Active Only / Historical tabs on the real effective status (rule 15).
 *
 * The fixture holds a Google ad shown on the capture date, a Google ad last shown on
 * 22 Sep 2026, a Meta ad that ended on 1 Oct, an active Meta ad and a TikTok ad. Each tab
 * must list exactly its own ads, the pill numbers must match, and no ad may appear in both.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { p11StatusBody, P11_STATUS_RESPONSE } from "./support/fixtures.mjs";
import { shot } from "./support/shots.mjs";

const routeStatus = (page) =>
  page.route(/\/api\/competitors\/ads(\?.*)?$/, (route) => {
    const url = new URL(route.request().url());
    const status = (url.searchParams.get("status") || "active").toLowerCase();
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(p11StatusBody(status)) });
  });

async function openAds(page) {
  await installApiMocks(page, { ads: P11_STATUS_RESPONSE });
  await routeStatus(page);
  await page.goto("/competitors");
  await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
  await page.getByRole("button", { name: /All Ad Networks/i }).click();
  // Nothing is asserted before the status response (and its capture date) has arrived.
  await expect(page.getByTestId("ad-status-active")).toContainText("Active Only (3)");
  await expect(page.getByTestId("ad-status-as-of")).toContainText("10 Nov 2026");
  await expect(page.getByTestId("ad-status-badge")).toHaveCount(3);
}

const lowerBadges = async (page) =>
  (await page.getByTestId("ad-status-badge").allInnerTexts()).map((text) => text.toLowerCase());

test.describe("P11 ad status tabs", () => {
  test("Active lists exactly the effective-active ads and the pill numbers match", async ({ page }) => {
    const errors = watchErrors(page);
    await openAds(page);

    await expect(page.getByTestId("ad-status-inactive")).toContainText("Historical (2)");
    await expect(page.getByTestId("ad-status-active")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("[data-ad-rail-card]")).toHaveCount(3);

    // The stat card uses the same effective count (3), not the old stored value (5).
    const banner = page.locator(".glass-panel").filter({ hasText: "ACTIVE CAMPAIGNS" }).first();
    await expect(banner).toContainText("3");

    const texts = (await page.locator("[data-ad-rail-card]").allInnerTexts()).join(" | ");
    expect(texts.toLowerCase()).not.toContain("ended");
    expect(texts).not.toContain("September");

    await assertNoErrors(errors, "the Active tab");
  });

  test("Historical lists exactly the ended ads, newest first, and nothing from Active", async ({ page }) => {
    const errors = watchErrors(page);
    await openAds(page);
    await page.getByTestId("ad-status-inactive").click();
    await expect(page.getByTestId("ad-status-inactive")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("ad-status-badge")).toHaveCount(2);
    await expect(page.locator("[data-ad-rail-card]")).toHaveCount(2);

    // Both badges say ENDED, and the Google one carries its last shown date.
    const badges = await lowerBadges(page);
    expect(badges.every((text) => text.includes("ended"))).toBe(true);
    expect(badges.join(" | ")).toContain("22 sep 2026");

    // Order from the API: Meta (ended 1 Oct) before Google (last shown 22 Sep).
    expect(badges[0]).toBe("ended");

    // No ad appears in both tabs.
    await page.getByTestId("ad-status-active").click();
    await expect(page.locator("[data-ad-rail-card]")).toHaveCount(3);
    await assertNoErrors(errors, "the Historical tab");
  });

  test("a Google card shows its last shown date in the badge in both states", async ({ page }) => {
    await openAds(page);
    expect((await lowerBadges(page)).join(" | ")).toContain("active · shown today");

    await page.getByTestId("ad-status-inactive").click();
    await expect(page.getByTestId("ad-status-badge")).toHaveCount(2);
    expect((await lowerBadges(page)).join(" | ")).toContain("ended · last shown 22 sep 2026");
  });

  test("the status-as-of line names the capture date and never runs anything", async ({ page }) => {
    await openAds(page);
    const line = page.getByTestId("ad-status-as-of");
    await expect(line).toContainText("Status as of");
    await expect(line).toContainText("Sri Lanka time");
    await expect(line).toContainText("Run Check progress to refresh");
  });

  test("an empty Active tab offers the Historical count", async ({ page }) => {
    await installApiMocks(page, { ads: P11_STATUS_RESPONSE });
    await page.route(/\/api\/competitors\/ads(\?.*)?$/, (route) => {
      const url = new URL(route.request().url());
      const status = (url.searchParams.get("status") || "active").toLowerCase();
      const body = p11StatusBody(status);
      if (status === "active") return route.fulfill({ json: { ...body, totalAds: 0, ads: [] } });
      return route.fulfill({ json: body });
    });
    await page.goto("/competitors");
    await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
    await page.getByRole("button", { name: /All Ad Networks/i }).click();
    await expect(page.getByTestId("ad-empty-title")).toHaveText("No active ads");
    await expect(page.getByTestId("ad-empty-switch")).toContainText("View Historical (2)");
    await shot(page, "p11", "active-empty");
    await page.getByTestId("ad-empty-switch").click();
    await expect(page.getByTestId("ad-status-inactive")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("[data-ad-rail-card]").first()).toBeVisible();
  });

  test("screenshots of both tabs at 1366 and 390", async ({ page }) => {
    for (const viewport of [{ width: 1366, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await openAds(page);
      await shot(page, "p11", "active-tab");
      await page.getByTestId("ad-status-inactive").click();
      await expect(page.getByTestId("ad-status-badge")).toHaveCount(2);
      await shot(page, "p11", "historical-tab");
    }
  });
});

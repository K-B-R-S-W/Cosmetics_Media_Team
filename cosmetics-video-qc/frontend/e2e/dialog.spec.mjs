/**
 * P4.2 STEP 4 — the redesigned ad Details dialog in the real browser.
 *
 * One test per media/content case (image, video with poster, video without poster,
 * expired image, long Sinhala copy with a long landing URL, inactive ad), each
 * screenshotted at 1440x900, 1024x768 and 390x844, plus the behaviour: Esc, overlay
 * click, Previous/Next (button and arrow keys), Technical details collapsed then
 * expanded, and the copy buttons.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { VIEWPORTS, shot } from "./support/shots.mjs";

const CASES = [
  { id: "ad-image", name: "image-ad", heading: "Spa Ceylon" },
  { id: "ad-video-poster", name: "video-with-poster", heading: "Spa Ceylon" },
  { id: "ad-video-noposter", name: "video-without-poster", heading: "Janet" },
  { id: "ad-expired", name: "expired-image", heading: "Janet" },
  { id: "ad-sinhala", name: "long-sinhala-and-long-url", heading: "essential.lk" },
  { id: "ad-inactive", name: "inactive-ad", heading: "orion xo" },
];

async function openAdsTab(page) {
  await installApiMocks(page);
  await page.goto("/competitors");
  await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
  await expect(page.getByText(/ACTIVE CAMPAIGNS/i)).toBeVisible();
}

async function openDialog(page, adId) {
  await page.locator(`[data-testid="ad-media"][data-ad-id="${adId}"]`).click();
  await expect(page.getByRole("dialog")).toBeVisible();
}

test.describe("ad details dialog", () => {
  for (const dialogCase of CASES) {
    test(`${dialogCase.name} renders at every viewport`, async ({ page }) => {
      await openAdsTab(page);
      await openDialog(page, dialogCase.id);
      await expect(page.getByRole("dialog").getByRole("heading", { name: dialogCase.heading })).toBeVisible();
      for (const viewport of VIEWPORTS) {
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await shot(page, "step4", dialogCase.name);
      }
    });
  }

  test("Esc and an overlay click close the dialog", async ({ page }) => {
    await openAdsTab(page);
    await openDialog(page, "ad-image");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);

    await openDialog(page, "ad-image");
    // Click the overlay just above the panel, so nothing inside it can swallow the click.
    const panel = await page.getByRole("dialog").boundingBox();
    await page.mouse.click(panel.x + panel.width / 2, Math.max(panel.y - 12, 6));
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });

  test("Previous and Next walk the competitor's ads, by button and arrow key", async ({ page }) => {
    await openAdsTab(page);
    await openDialog(page, "ad-image");
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Spa Ceylon" })).toBeVisible();
    await expect(dialog.getByText("Turmeric glow serum — festive launch. Shop now at cosmetics.lk.")).toBeVisible();

    await dialog.getByRole("button", { name: /Next ad/i }).click();
    await expect(dialog.getByText("Three-step night routine for glowing skin.")).toBeVisible();
    await page.keyboard.press("ArrowLeft");
    await expect(dialog.getByText("Turmeric glow serum — festive launch. Shop now at cosmetics.lk.")).toBeVisible();
    await page.keyboard.press("ArrowRight");
    await expect(dialog.getByText("Three-step night routine for glowing skin.")).toBeVisible();
    await shot(page, "step4", "prev-next");
  });

  test("Technical details start collapsed and expand", async ({ page }) => {
    await openAdsTab(page);
    await openDialog(page, "ad-image");
    const toggle = page.getByRole("button", { name: /Technical details/i });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByText("Ad archive id")).toHaveCount(0);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("dialog").getByText("Ad archive id")).toBeVisible();
    await shot(page, "step4", "technical-expanded");
  });

  test("the copy buttons copy the ad copy and the ad id", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await openAdsTab(page);
    await openDialog(page, "ad-image");
    await page.getByRole("button", { name: "Copy AD", exact: true }).click();
    await expect(page.getByRole("button", { name: "Copied", exact: true }).first()).toBeVisible();
    await page.getByRole("button", { name: /^Copy ad id$/ }).click();
    const footer = page.locator(".ad-dialog-footer");
    await expect(footer.getByRole("button", { name: /^Copied$/ })).toBeVisible();
    const clipboard = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboard).toBe("2001");
  });

  test("long Sinhala copy has a Show more toggle and a readable font stack", async ({ page }) => {
    await openAdsTab(page);
    await openDialog(page, "ad-sinhala");
    const copy = page.locator(".ad-copy-text");
    const fontFamily = await copy.evaluate((node) => getComputedStyle(node).fontFamily);
    expect(fontFamily.toLowerCase()).toContain("iskoola");
    await expect(page.getByRole("button", { name: "Show more" })).toBeVisible();
    await page.getByRole("button", { name: "Show more" }).click();
    await expect(page.getByRole("button", { name: "Show less" })).toBeVisible();
    await shot(page, "step4", "sinhala-expanded");
  });

  test("an expired image in the dialog says so", async ({ page }) => {
    await openAdsTab(page);
    await openDialog(page, "ad-expired");
    await expect(page.getByRole("dialog")).toContainText("Preview expired - open in Ad Library");
    // Both the hero placeholder and the sticky footer offer the Ad Library link.
    await expect(page.getByRole("dialog").getByRole("link", { name: /Open in Ad Library/i }).first()).toBeVisible();
  });

  test("an inactive ad is labelled Stopped and the dialog has no console error", async ({ page }) => {
    const errors = watchErrors(page);
    await openAdsTab(page);
    await openDialog(page, "ad-inactive");
    await expect(page.getByRole("dialog").getByText("Stopped", { exact: true })).toBeVisible();
    await assertNoErrors(errors.filter((message) => !/status of 404/i.test(message)));
  });
});

/**
 * P5 STEP 3e — TikTok competitor ads in the Ad Intelligence tab (rule 15).
 *
 * Two shapes: a Creative Center top ad (source tiktok_creative_center, cover cached) and an
 * Adyntel Spark ad (source tiktok_spark, no cover at all), plus the honest partial note, the
 * popup's "Open on TikTok" and the per-source check-result text.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { ASSET } from "./support/fixtures.mjs";
import { VIEWPORTS, shot } from "./support/shots.mjs";

const TIKTOK_ADS = [
  {
    id: "tt-top",
    competitor: "Spa Ceylon",
    platform: "tiktok",
    adArchiveId: "7535774552503943184",
    source: "tiktok_creative_center",
    adText: "කොල්ලෝ උල්ලපු under eye serum",
    adFormat: "video",
    ctaText: null,
    publisherPlatforms: ["tiktok"],
    isActive: true,
    startDate: "2026-11-05",
    endDate: null,
    daysRunning: null,
    variants: null,
    reachEstimate: null,
    spendRange: null,
    budgetTier: "Medium",
    creativeUrls: [],
    adDetailUrl: "https://ads.tiktok.com/business/creativecenter/topads/7535774552503943184/pc/en",
    previewCacheUrl: ASSET.poster,
    preview: { kind: "image", posterUrl: ASSET.poster, imageUrls: [ASSET.poster], videoUrls: [] },
    details: {
      platform: "tiktok",
      groups: [{ title: "Creative", fields: [{ label: "Budget level", value: "Medium" }] }],
      notProvided: ["spend", "reach", "impressions"],
      adLibraryUrl: "https://ads.tiktok.com/business/creativecenter/topads/7535774552503943184/pc/en",
    },
  },
  {
    id: "tt-spark",
    competitor: "Blushme",
    platform: "tiktok",
    adArchiveId: "7702032852698926343",
    source: "tiktok_spark",
    adText: "Blackheads, be gone! Meet your Medicube Zero Pore Blackhead Routine",
    adFormat: "video",
    ctaText: null,
    publisherPlatforms: ["tiktok"],
    isActive: true,
    startDate: "2026-10-29",
    endDate: null,
    daysRunning: null,
    variants: null,
    reachEstimate: null,
    spendRange: null,
    budgetTier: null,
    creativeUrls: [],
    adDetailUrl: "https://www.tiktok.com/@blushme.lk/video/7702032852698926343",
    previewCacheUrl: null,
    // No cover at all: the card must say so instead of showing an empty box.
    preview: { kind: "video", posterUrl: null, imageUrls: [], videoUrls: [] },
    details: {
      platform: "tiktok",
      groups: [{ title: "Creative", fields: [{ label: "Region", value: "LK" }] }],
      notProvided: ["spend", "reach", "impressions"],
      adLibraryUrl: "https://www.tiktok.com/@blushme.lk/video/7702032852698926343",
    },
  },
];

const ADS_PAYLOAD = {
  totalAds: TIKTOK_ADS.length,
  totalStored: TIKTOK_ADS.length,
  platforms: ["tiktok"],
  ads: TIKTOK_ADS,
};

async function openTikTokTab(page) {
  await installApiMocks(page, { ads: ADS_PAYLOAD });
  await page.goto("/competitors");
  await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
  await page.getByRole("button", { name: /TikTok ads \(partial\)/i }).click();
  await expect(page.getByTestId("tiktok-partial-note")).toBeVisible();
}

test.describe("TikTok competitor ads", () => {
  test("both sources render with their own chip and the honest note", async ({ page }) => {
    const errors = watchErrors(page);
    await openTikTokTab(page);

    await expect(page.getByTestId("tiktok-partial-note")).toContainText(
      /does not publish a full ad list for Sri Lanka/i,
    );
    await expect(page.getByText("TikTok top ad")).toBeVisible();
    await expect(page.getByText("TikTok boosted post")).toBeVisible();
    await expect(page.getByText(/Spa Ceylon/).first()).toBeVisible();
    await expect(page.getByText(/Blushme/).first()).toBeVisible();

    for (const viewport of VIEWPORTS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await shot(page, "step3", "tiktok-ads");
    }
    await assertNoErrors(errors, "the TikTok ads tab");
  });

  test("the popup opens the TikTok post, not a Meta library page", async ({ page }) => {
    await openTikTokTab(page);
    await page.locator('[data-testid="ad-media"][data-ad-id="tt-spark"]').click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const link = dialog.getByRole("link", { name: /Open on TikTok/i }).first();
    await expect(link).toHaveAttribute("href", "https://www.tiktok.com/@blushme.lk/video/7702032852698926343");
    await shot(page, "step3", "tiktok-popup");
  });

  test("the check result shows one line per source", async ({ page }) => {
    await installApiMocks(page, { ads: ADS_PAYLOAD });
    await page.route(/\/api\/competitors\/check\/[^/?]+/, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          run: {
            id: "run-1",
            status: "completed",
            cost_usd: 0.31,
            per_competitor_results: [{
              name: "Spa Ceylon",
              ads_kept: 1,
              tiktok_ads: {
                // P5.2: the brand search replaced the three-list sweep, so the line names
                // the keywords, the competitors with ads and the spend.
                lines: [
                  "TikTok brand search: 31 keywords, 3 competitors with ads, $0.42 spent",
                  "Adyntel: 2 resolved, 3 not resolved or no ads, 5 credits",
                ],
              },
            }],
          },
          reportId: null,
        }),
      }),
    );
    await page.goto("/competitors");
    await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
    await page.getByRole("button", { name: /Check progress/i }).click();
    await page.getByRole("button", { name: /^Start check$/i }).click();
    // The finished check is a summary card; the per-source lines are under View details.
    await expect(page.getByTestId("check-message")).toBeVisible({ timeout: 15_000 });
    await page.getByTestId("check-details-toggle").click();
    await expect(
      page.getByText(/TikTok brand search: 31 keywords, 3 competitors with ads, \$0\.42 spent/),
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/Adyntel: 2 resolved/)).toBeVisible();
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await shot(page, "step3", "check-tiktok-status");
    }
  });
});

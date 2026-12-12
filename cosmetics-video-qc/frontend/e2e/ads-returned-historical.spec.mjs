/**
 * Saved ads the newest check no longer returns are listed in Historical, never hidden.
 *
 * The fixture holds one Meta ad that is still running (returned by the newest check, but
 * outside the newest N), one Meta ad the newest check did not return ("not_returned") and
 * one older row with no marker ("older_scan"). Active must list only the first; Historical
 * the other two with their own wording; no ad may be in both tabs.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { ADS } from "./support/fixtures.mjs";
import { shot } from "./support/shots.mjs";

const ADS_FIXTURE = [
  {
    ...ADS[0], id: "ret-running", competitor: "angel beauty", platform: "meta",
    adArchiveId: "8001", adText: "Still running, outside the newest 2.",
    isActive: true, storedIsActive: true, historicalReason: null,
    lastSeenAt: "2026-12-07T12:00:00Z", statusSortDate: "", referenceDate: "2026-12-07",
  },
  {
    ...ADS[1], id: "ret-gone", competitor: "angel beauty", platform: "meta",
    adArchiveId: "8002", adText: "No longer returned by the ad library.",
    isActive: false, storedIsActive: true, historicalReason: "not_returned",
    lastSeenAt: "2026-11-20T12:00:00Z", statusSortDate: "2026-11-20", referenceDate: "2026-12-07",
  },
  {
    ...ADS[0], id: "ret-old", competitor: "angel beauty", platform: "meta",
    adArchiveId: "8003", adText: "Saved before the returned marker existed.",
    isActive: false, storedIsActive: true, historicalReason: "older_scan",
    lastSeenAt: "2026-11-10T12:00:00Z", statusSortDate: "2026-11-10", referenceDate: "2026-12-07",
  },
];

const body = (status) => {
  const active = ADS_FIXTURE.filter((ad) => ad.isActive);
  const inactive = ADS_FIXTURE.filter((ad) => !ad.isActive)
    .sort((a, b) => String(b.statusSortDate).localeCompare(String(a.statusSortDate)));
  const ads = status === "inactive" ? inactive : (status === "all" ? ADS_FIXTURE : active);
  return {
    totalAds: ads.length,
    totalStored: ADS_FIXTURE.length,
    counts: { active: active.length, inactive: inactive.length, total: ADS_FIXTURE.length },
    status,
    statusAsOf: "2026-12-07T18:11:00+05:30",
    olderCaptureExcluded: 2,
    platforms: ["meta"],
    competitorCounts: [{ competitor: "angel beauty", sources: [] }],
    ads,
  };
};

async function open(page) {
  await installApiMocks(page, { ads: body("active") });
  await page.route(/\/api\/competitors\/ads(\?.*)?$/, (route) => {
    const status = (new URL(route.request().url()).searchParams.get("status") || "active").toLowerCase();
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body(status)) });
  });
  await page.goto("/competitors");
  await page.getByRole("button", { name: /Ad Intelligence & Creative Library/i }).click();
  await page.getByRole("button", { name: /All Ad Networks/i }).click();
  await expect(page.getByTestId("ad-status-active")).toContainText("Active Only (1)");
}

test.describe("saved ads the newest check no longer returns", () => {
  test("Active lists only the still-running ad", async ({ page }) => {
    const errors = watchErrors(page);
    await open(page);
    await expect(page.locator("[data-ad-rail-card]")).toHaveCount(1);
    await expect(page.getByTestId("ad-status-inactive")).toContainText("Historical (2)");
    await assertNoErrors(errors, "the Active tab");
  });

  test("Historical lists both saved ads with their own wording", async ({ page }) => {
    const errors = watchErrors(page);
    await open(page);
    await page.getByTestId("ad-status-inactive").click();
    await expect(page.locator("[data-ad-rail-card]")).toHaveCount(2);
    const badges = (await page.getByTestId("ad-status-badge").allInnerTexts()).map((t) => t.toLowerCase());
    expect(badges.join(" | ")).toContain("no longer running");
    expect(badges.join(" | ")).toContain("older check");
    expect(badges.join(" | ")).toContain("last seen");
    // Not mislabelled as ended: Meta reported no end date for either ad.
    expect(badges.every((text) => !text.startsWith("ended"))).toBe(true);
    await assertNoErrors(errors, "the Historical tab");
  });

  test("screenshots of Historical at 1440, 820 and 390", async ({ page }) => {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 820, height: 1000 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await open(page);
      await page.getByTestId("ad-status-inactive").click();
      await expect(page.locator("[data-ad-rail-card]")).toHaveCount(2);
      await shot(page, "returned", `historical-${viewport.width}`);
    }
  });
});

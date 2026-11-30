/**
 * P9 STEP 2 — dismissible banners (rule 15).
 *
 * A scan result, a check result and the stale-sync note all stay until they are closed,
 * come back for a NEW result, and keep their dismissal after a reload in the same session.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { POSTS_RESPONSE } from "./support/fixtures.mjs";
import { shot } from "./support/shots.mjs";

const STALE_POSTS = {
  ...POSTS_RESPONSE,
  lastSync: "2026-09-01T00:00:00Z",
  lastRun: "2026-09-01T00:00:00Z",
};

const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

async function openTab(page, posts, tab) {
  await installApiMocks(page, { posts });
  await page.goto("/competitors");
  await page.getByRole("button", { name: tab }).click();
}

// The tab label is "Organic Feed" and it also renders its post count, so the
// matcher must be a prefix rather than the old retired "Organic Feed & Trends".
const ORGANIC = /^Organic Feed/i;
const ADS = /Ad Intelligence & Creative Library/i;

test.describe("P9 dismissible banners", () => {
  test("the scan banner closes with X and stays closed after a reload", async ({ page }) => {
    const errors = watchErrors(page);
    await openTab(page, STALE_POSTS, ORGANIC);

    const banner = page.getByTestId("scan-summary");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("Scan finished");
    await shot(page, "p9", "banner-before-dismiss");

    await banner.getByRole("button", { name: "Dismiss" }).click();
    await expect(banner).toHaveCount(0);
    await shot(page, "p9", "banner-after-dismiss");

    // Same session, same scan result: still closed after a reload.
    await page.reload();
    await page.getByRole("button", { name: ORGANIC }).click();
    await expect(page.getByTestId("scan-summary")).toHaveCount(0);
    await assertNoErrors(errors, "the dismissed scan banner");
  });

  test("a NEW scan shows the banner again", async ({ page }) => {
    await openTab(page, STALE_POSTS, ORGANIC);
    await page.getByTestId("scan-summary").getByRole("button", { name: "Dismiss" }).click();
    await expect(page.getByTestId("scan-summary")).toHaveCount(0);

    // The next scan finished with a new run id — the banner must come back.
    const nextScan = {
      ...STALE_POSTS,
      scan: { ...STALE_POSTS.scan, runId: "scan-2", finishedAt: "2026-11-09T20:00:00Z" },
    };
    await page.route(/\/api\/competitors(\?.*)?$/, (route) => {
      const url = new URL(route.request().url());
      const platform = (url.searchParams.get("platform") || "all").toLowerCase();
      if (platform === "all") return route.fulfill(json(nextScan));
      return route.fulfill(json({
        ...nextScan,
        posts: (nextScan.posts || []).filter((post) => String(post.platform || "").toLowerCase() === platform),
      }));
    });
    await page.reload();
    await page.getByRole("button", { name: ORGANIC }).click();
    await expect(page.getByTestId("scan-summary")).toBeVisible();
  });

  test("the check result banner and the stale-sync note also close", async ({ page }) => {
    // The stale-sync note lives on the organic feed, so it is closed there first.
    await openTab(page, STALE_POSTS, ORGANIC);
    const stale = page.getByTestId("stale-sync-note");
    await expect(stale).toBeVisible();
    await stale.getByRole("button", { name: "Dismiss" }).click();
    await expect(stale).toHaveCount(0);

    await page.getByRole("button", { name: ADS }).click();
    await page.getByRole("button", { name: /Check .*progress|Check progress/i }).first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Start check" }).click();

    const notice = page.getByTestId("check-message");
    await expect(notice).toBeVisible();
    await shot(page, "p9", "banner-check-before-dismiss");
    await notice.getByRole("button", { name: "Dismiss" }).click();
    await expect(page.getByTestId("check-message")).toHaveCount(0);
    await shot(page, "p9", "banner-check-dismissed");
  });

  test("the banner dismisses at 390px too", async ({ page }) => {
    const errors = watchErrors(page);
    await openTab(page, STALE_POSTS, ORGANIC);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(200);
    const banner = page.getByTestId("scan-summary");
    await expect(banner).toBeVisible();
    await shot(page, "p9", "banner-390");
    await banner.getByRole("button", { name: "Dismiss" }).click({ force: true });
    await expect(page.getByTestId("scan-summary")).toHaveCount(0);
    await assertNoErrors(errors, "the 390px banner");
  });
});

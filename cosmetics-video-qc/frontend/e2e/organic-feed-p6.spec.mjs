/**
 * P6 — Organic Feed & Trends (rule 15).
 *
 * Every state is driven with network fixtures: hidden Instagram counts, a real zero, a
 * null view count, long Sinhala captions, hashtag lists, an empty YouTube tab, a failed
 * Facebook scan, a stale last sync and the real weekly schedule.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { POSTS_RESPONSE } from "./support/fixtures.mjs";
import { VIEWPORTS, shot } from "./support/shots.mjs";

const noYoutube = {
  ...POSTS_RESPONSE,
  platformCounts: { ...POSTS_RESPONSE.platformCounts, youtube: 0 },
  platformRows: { ...POSTS_RESPONSE.platformRows, youtube: 0 },
  posts: POSTS_RESPONSE.posts.filter((post) => post.platform !== "youtube"),
};

const failedFacebook = {
  ...POSTS_RESPONSE,
  platformCounts: { ...POSTS_RESPONSE.platformCounts, facebook: 0 },
  posts: POSTS_RESPONSE.posts.filter((post) => post.platform !== "facebook"),
  scan: {
    ...POSTS_RESPONSE.scan,
    results: [
      ...POSTS_RESPONSE.scan.results,
      { competitor: "Janet", platform: "facebook", account: "janet", posts_added: 0, posts_skipped: 0, error: "provider timeout" },
    ],
  },
};

const stale = {
  ...POSTS_RESPONSE,
  lastSync: "2026-10-01T00:00:00Z",
  lastRun: "2026-10-01T00:00:00Z",
};

async function shotAll(page, name) {
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await shot(page, "p6", name);
  }
}

test.describe("P6 organic feed", () => {
  test("all four platforms render honest counts, dates and hashtags", async ({ page }) => {
    const errors = watchErrors(page);
    await installApiMocks(page, { posts: POSTS_RESPONSE });
    await page.goto("/competitors");

    await expect(page.getByText("New turmeric glow serum for the festive season")).toBeVisible();
    await expect(page.getByText("Three-step night routine")).toBeVisible();
    await expect(page.getByText("YouTube short")).toBeVisible();
    await expect(page.getByText("A real zero stays zero")).toBeVisible();

    const body = await page.locator("body").innerText();
    expect(body).not.toMatch(/-1/);
    expect(body).not.toMatch(/2026-10-04T18:29:32/);
    expect(body).toContain("4 Oct 2026");
    expect(body).toContain("#skincare #microneedling #prp");
    expect(body).not.toContain("skincaremicroneedlingprp");
    expect(body).toContain("No public metrics");
    // RUN 11: the current copy, naming the real local time. The old
    // "Scheduled weekly: Sundays 03:00" string no longer exists anywhere;
    // scheduleStatus() now renders "Next scan: <day> at 01:30 (Sri Lanka time)"
    // because the Vercel cron "0 20 * * *" UTC fires at 01:30 Sri Lanka.
    expect(body).toContain("Next scan: Sunday at 01:30 (Sri Lanka time)");
    expect(body).not.toContain("Nightly");
    expect(body).toContain("5 Nov 2026, 19:49 (Sri Lanka time)");
    expect(body).toContain("Scan finished:");

    await expect(page.getByTestId("platform-count-instagram")).toHaveText("2");
    await expect(page.getByTestId("platform-count-tiktok")).toHaveText("1");
    await expect(page.getByTestId("platform-count-youtube")).toHaveText("1");
    await expect(page.getByTestId("platform-count-facebook")).toHaveText("1");

    await shotAll(page, "organic-feed-all-platforms");
    await assertNoErrors(errors, "the Organic Feed with all four platforms");
  });

  test("an empty YouTube tab explains that no channel is configured", async ({ page }) => {
    const errors = watchErrors(page);
    await installApiMocks(page, { posts: noYoutube });
    await page.goto("/competitors");
    await page.getByRole("button", { name: /^YOUTUBE\b/i }).click();
    await expect(page.getByTestId("empty-reason")).toContainText(/No YouTube channel link configured/i);
    await shotAll(page, "organic-feed-empty-youtube");
    await assertNoErrors(errors, "the empty YouTube tab");
  });

  test("an empty Facebook tab explains the failed scan", async ({ page }) => {
    const errors = watchErrors(page);
    await installApiMocks(page, { posts: failedFacebook });
    await page.goto("/competitors");
    await page.getByRole("button", { name: /^FACEBOOK\b/i }).click();
    await expect(page.getByTestId("empty-reason")).toContainText(/Scan failed: provider timeout/i);
    await shotAll(page, "organic-feed-failed-facebook");
    await assertNoErrors(errors, "the failed Facebook tab");
  });

  test("a stale last sync shows the amber scheduler note", async ({ page }) => {
    const errors = watchErrors(page);
    await installApiMocks(page, { posts: stale });
    await page.goto("/competitors");
    await expect(page.getByTestId("stale-sync-note")).toContainText(/scheduler may not be running/i);
    // The warning used to render twice: an inline line under the schedule status
    // and the dismissible banner. The banner is now the single warning.
    await expect(page.getByText(/scheduler may not be running/i)).toHaveCount(1);
    await expect(page.getByTestId("schedule-stale-text")).toHaveCount(0);
    await expect(page.getByTestId("schedule-status-text")).toBeVisible();
    await shotAll(page, "organic-feed-stale-sync");
    await assertNoErrors(errors, "the stale sync note");
  });

  test("the shared competitor picker filters the organic feed", async ({ page }) => {
    const errors = watchErrors(page);
    await installApiMocks(page, { posts: POSTS_RESPONSE });
    await page.goto("/competitors");
    await expect(page.getByText("New turmeric glow serum for the festive season")).toBeVisible();

    await page.getByLabel(/^Competitors: All competitors/i).click();
    await page.getByRole("button", { name: /^Clear$/ }).click();
    await page.getByRole("option", { name: /Spa Ceylon/ }).click();
    await page.keyboard.press("Escape");

    await expect(page.getByText("New turmeric glow serum for the festive season")).toBeVisible();
    await expect(page.getByText("Three-step night routine")).toHaveCount(0);
    await shotAll(page, "organic-feed-brand-filter");
    await assertNoErrors(errors, "the organic brand filter");
  });
});

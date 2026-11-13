/**
 * P40 — the leaderboard platform chips.
 *
 * The dashboard API returns ONE row per account (platform "all") with the per-platform
 * rows nested in row.platforms. Filtering those top-level rows by row.platform made every
 * chip empty. The fixture below is built the same way the API builds it, with all four
 * platforms, so each chip must rank the real nested rows.
 */
import { test, expect } from "@playwright/test";
import { installApiMocks, watchErrors, assertNoErrors } from "./support/mockApi.mjs";
import { P13_DASHBOARD_RESPONSE } from "./support/fixtures.mjs";
import { VIEWPORTS, shot } from "./support/shots.mjs";
import {
  PLATFORMS,
  PLATFORM_LABELS,
  aggregateByAccount,
  statsSnapshot,
  summariseGroup,
} from "../src/lib/leaderboard.js";

const NOW = new Date("2026-11-10T00:00:00Z").getTime();
const daysAgo = (days) => new Date(NOW - days * 24 * 3600 * 1000).toISOString();

const ACCOUNTS = Array.from({ length: 16 }, (_, index) => `Brand ${String(index + 1).padStart(2, "0")}`);
const INDEX = new Map(ACCOUNTS.map((account, index) => [account, index]));

const PLATFORM_SPECS = {
  instagram: { label: "Instagram", followers: (index) => 100_000 - index * 1000 },
  tiktok: { label: "TikTok", followers: (index) => 50_000 + index * 1000 },
  facebook: { label: "Facebook", followers: (index) => 5000 + index * 700 },
  youtube: { label: "YouTube", followers: (index) => 20_000 + index * 1300 },
};

function postFor(account, platform, index, postIndex) {
  const days = postIndex === 0 ? 2 : 9;
  return {
    id: `${account}-${platform}-${postIndex}`,
    competitor_name: account,
    platform,
    post_url: `https://example.com/${encodeURIComponent(account)}/${platform}/${postIndex}`,
    caption: `${PLATFORM_SPECS[platform].label} reel for ${account}`,
    posted_at: daysAgo(days),
    post_date: daysAgo(days),
    views: 10_000 + index * 100 + postIndex * 1000,
    likes: 500 + index,
    comments: 10,
    shares: 2,
    saves: null,
  };
}

function platformRow(account, platform, index) {
  const followers = PLATFORM_SPECS[platform].followers(index);
  const posts = [0, 1].map((postIndex) => postFor(account, platform, index, postIndex));
  const options = { now: NOW, followers, previousFollowers: followers - 100 };
  return {
    account,
    platform,
    platformLabel: PLATFORM_SPECS[platform].label,
    isOwn: false,
    postsForAggregate: posts,
    ...summariseGroup(posts, options),
    stats30d: statsSnapshot(summariseGroup(posts, { ...options, statsWindow: "30d" })),
  };
}

function dashboardResponse(platforms) {
  const rows = aggregateByAccount(
    ACCOUNTS.flatMap((account, index) => platforms.map((platform) => platformRow(account, platform, index))),
    { now: NOW },
  );
  return {
    ...P13_DASHBOARD_RESPONSE,
    asOf: "2026-11-09T20:00:00Z",
    leaderboard: {
      metric: "followers",
      requestedMetric: "followers",
      metricLabel: "Followers",
      metricNotice: null,
      platform: "all",
      total: rows.length,
      accounts: rows.length,
      rows,
    },
  };
}

function expectedOrder(platforms) {
  const value = (index) => platforms.reduce(
    (total, platform) => total + PLATFORM_SPECS[platform].followers(index),
    0,
  );
  return [...ACCOUNTS].sort((a, b) => {
    const diff = value(INDEX.get(b)) - value(INDEX.get(a));
    return diff || a.localeCompare(b);
  });
}

const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

async function openBoard(page, response) {
  await installApiMocks(page);
  // Last matching handler wins, so the dashboard override comes after the shared mocks.
  await page.route(/\/api\/dashboard\/growth(\?.*)?$/, (route) => route.fulfill(json({ windows: {}, postsWithHistory: 0 })));
  await page.route(/\/api\/dashboard(\?.*)?$/, (route) => route.fulfill(json(response)));
  await page.goto("/");
  await expect(page.getByTestId("leaderboard-card")).toBeVisible();
  await expect(page.getByTestId("leaderboard-row").first()).toBeVisible();
}

test("P40 each platform chip ranks its nested rows by followers", async ({ page }) => {
  const errors = watchErrors(page);
  await openBoard(page, dashboardResponse(PLATFORMS));

  for (const platform of PLATFORMS) {
    await page.getByTestId(`leaderboard-platform-${platform}`).click();
    await expect(page.getByTestId(`leaderboard-platform-${platform}`)).toHaveAttribute("aria-pressed", "true");

    // 16 accounts on every platform: 14 rows on the card, Show all (16).
    await expect(page.getByTestId("leaderboard-row")).toHaveCount(14);
    await expect(page.getByTestId("leaderboard-show-all")).toHaveText("Show all (16)");
    expect(await page.getByTestId("leaderboard-row-account").allTextContents())
      .toEqual(expectedOrder([platform]).slice(0, 14));

    // A platform view says the platform label under every row, never "All platforms".
    const subtitles = await page.getByTestId("leaderboard-row-platform").allTextContents();
    expect(new Set(subtitles)).toEqual(new Set([PLATFORM_LABELS[platform]]));
  }

  // Back to All restores one row per account, ranked by the summed followers.
  await page.getByTestId("leaderboard-platform-all").click();
  await expect(page.getByTestId("leaderboard-row")).toHaveCount(14);
  await expect(page.getByTestId("leaderboard-show-all")).toHaveText("Show all (16)");
  expect(await page.getByTestId("leaderboard-row-account").allTextContents())
    .toEqual(expectedOrder(PLATFORMS).slice(0, 14));
  const allSubtitle = await page.getByTestId("leaderboard-row-platform").first().textContent();
  await expect(page.getByTestId("leaderboard-platform-badges").first()).toBeVisible();
  expect(allSubtitle).not.toContain("1 platforms");
  await assertNoErrors(errors, "the platform chips");
});

test("P40 a platform with no data shows the empty state and All restores the accounts", async ({ page }) => {
  const platformsWithData = ["instagram", "tiktok", "facebook"];
  await openBoard(page, dashboardResponse(platformsWithData));

  await page.getByTestId("leaderboard-platform-youtube").click();
  await expect(page.getByTestId("leaderboard-empty")).toBeVisible();
  await expect(page.getByTestId("leaderboard-empty")).toContainText("No accounts to rank yet");
  await expect(page.getByTestId("leaderboard-row")).toHaveCount(0);
  await expect(page.getByTestId("leaderboard-show-all")).toHaveCount(0);

  await page.getByTestId("leaderboard-platform-all").click();
  await expect(page.getByTestId("leaderboard-row")).toHaveCount(14);
  expect(await page.getByTestId("leaderboard-row-account").allTextContents())
    .toEqual(expectedOrder(platformsWithData).slice(0, 14));
});

test("P40 an account's expanded panel still opens under a platform chip", async ({ page }) => {
  await openBoard(page, dashboardResponse(PLATFORMS));
  await page.getByTestId("leaderboard-platform-instagram").click();
  await page.getByTestId("leaderboard-row").first().click();

  await expect(page.getByTestId("leaderboard-detail")).toBeVisible();
  await expect(page.getByTestId("leaderboard-platform-tab-instagram")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("leaderboard-detail")).toContainText("Instagram");
  await expect(page.getByTestId("leaderboard-top-reel").first()).toHaveAttribute("data-platform", "instagram");
});

test("P40 screenshots of the Instagram and YouTube chips", async ({ page }) => {
  await openBoard(page, dashboardResponse(PLATFORMS));
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.getByTestId("leaderboard-platform-instagram").click();
    await expect(page.getByTestId("leaderboard-platform-instagram")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("leaderboard-card").scrollIntoViewIfNeeded();
    await shot(page, "p40", "instagram-chip");

    await page.getByTestId("leaderboard-platform-youtube").click();
    await expect(page.getByTestId("leaderboard-platform-youtube")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("leaderboard-card").scrollIntoViewIfNeeded();
    await shot(page, "p40", "youtube-chip");
  }
});

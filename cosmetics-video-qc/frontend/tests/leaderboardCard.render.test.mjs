import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";

import { setupDom, clearConsoleErrors } from "./support/dom.mjs";

setupDom();
const { render, screen, cleanup } = await import("@testing-library/react");
const LeaderboardCard = (await import("../src/app/components/LeaderboardCard.jsx")).default;

function row(account, medianViews, rank, overrides = {}) {
  return {
    account,
    platform: "all",
    platformLabel: "All platforms",
    platforms: [],
    followers: null,
    medianViews,
    avgLikes: null,
    avgComments: null,
    avgShares: null,
    engagementPerView: null,
    followerGrowth: null,
    reels: 1,
    reels30d: 1,
    reelsTotal: 1,
    postsPerWeek: null,
    topReels: [],
    rank,
    rankValue: medianViews,
    ...overrides,
  };
}

beforeEach(() => {
  cleanup();
  clearConsoleErrors();
});

after(() => {
  cleanup();
});

test("B1 the card starts on the metric the server actually ranked", () => {
  const leaderboard = {
    metric: "medianViews",
    requestedMetric: "followers",
    metricLabel: "Median views",
    metricNotice: "Followers not captured yet. Run Scan Trends to fill.",
    accounts: 2,
    rows: [row("Alpha", 900, 1), row("Beta", 400, 2)],
  };

  render(createElement(LeaderboardCard, { leaderboard, asOf: null }));

  const rows = screen.getAllByTestId("leaderboard-row");
  assert.equal(rows.length, 2);
  assert.match(rows[0].querySelector('[data-testid="leaderboard-row-metric"]').textContent, /900/);
  assert.match(rows[1].querySelector('[data-testid="leaderboard-row-metric"]').textContent, /400/);
  assert.doesNotMatch(rows[0].querySelector('[data-testid="leaderboard-row-metric"]').textContent, /--/);
  assert.match(screen.getByTestId("leaderboard-notice").textContent, /Followers not captured/);
});

test("R2-11 the All row reports a platform with no audience data", () => {
  const platforms = [
    { platform: "instagram", platformLabel: "Instagram", followers: 10_000 },
    { platform: "tiktok", platformLabel: "TikTok", followers: 5_000 },
    { platform: "facebook", platformLabel: "Facebook", followers: 2_000 },
    { platform: "youtube", platformLabel: "YouTube", followers: null },
  ];
  const leaderboard = {
    metric: "followers",
    requestedMetric: "followers",
    metricLabel: "Audience (followers + subscribers)",
    metricNotice: null,
    accounts: 1,
    rows: [row("Alpha", 900, 1, {
      followers: 17_000,
      platforms,
      followersPlatformsKnown: 3,
      followersMissingPlatforms: ["youtube"],
    })],
  };

  render(createElement(LeaderboardCard, { leaderboard, asOf: null }));

  const note = screen.getByTestId("leaderboard-audience-note");
  assert.match(note.textContent, /3 of 4 platforms have audience data/);
  assert.match(note.getAttribute("title"), /YouTube/);
  assert.doesNotMatch(screen.getByTestId("leaderboard-row").textContent, /1 platforms/);
});

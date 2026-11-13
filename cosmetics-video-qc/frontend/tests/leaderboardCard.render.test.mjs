import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";

import { setupDom, clearConsoleErrors } from "./support/dom.mjs";

setupDom();
const { render, screen, cleanup } = await import("@testing-library/react");
const LeaderboardCard = (await import("../src/app/components/LeaderboardCard.jsx")).default;

function row(account, medianViews, rank) {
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
  assert.match(rows[0].textContent, /900/);
  assert.match(rows[1].textContent, /400/);
  assert.doesNotMatch(rows[0].textContent, /--/);
  assert.match(screen.getByTestId("leaderboard-notice").textContent, /Followers not captured/);
});

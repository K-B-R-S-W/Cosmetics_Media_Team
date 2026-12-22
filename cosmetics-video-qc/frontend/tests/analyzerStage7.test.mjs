import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import {
  setupDom,
  installFetchMock,
  assertNoUndefinedErrors,
  clearConsoleErrors,
} from "./support/dom.mjs";
import { proposedSlot } from "../src/lib/forecastNarrative.js";
import { formatPresenterDate, groupEarlierVideos } from "../src/app/analyzer/analyzerHelpers.js";

setupDom();
const { render, screen, fireEvent, waitFor, cleanup } = await import("@testing-library/react");
const ReportForecastCard = (await import("../src/app/analyzer/components/ReportForecastCard.jsx")).default;
const ReportVerdictSection = (await import("../src/app/analyzer/components/ReportVerdictSection.jsx")).default;
const GrowthTracker = (await import("../src/app/components/GrowthTracker.jsx")).default;

beforeEach(() => {
  cleanup();
  clearConsoleErrors();
});
after(() => cleanup());

test("proposedSlot converts legacy UTC bucket in not-enough-data note without double conversion", () => {
  const slot = proposedSlot({
    timingFit: {
      bucket: "Wednesday 05:00-06:00",
      sample_size: 2,
      avg_engagement_rate_in_bucket: null,
      note: "Not enough data: needs at least 5 posts in Wednesday 05:00-06:00; found 2.",
    },
  });
  assert.equal(slot.available, false);
  assert.match(slot.note, /Wed 10:30–11:30 \(Sri Lanka time\)/);
  assert.doesNotMatch(slot.note, /Wednesday 05:00-06:00/);

  const alreadyConverted = proposedSlot({
    timingFit: {
      bucket: "Wednesday 05:00-06:00",
      sample_size: 2,
      avg_engagement_rate_in_bucket: null,
      note: slot.note,
    },
  });
  assert.equal(alreadyConverted.note, slot.note);
});

test("formatPresenterDate and groupEarlierVideos group repeated filenames and count repeated dates", () => {
  assert.equal(formatPresenterDate("2026-12-08"), "8 Dec 2026");
  assert.equal(formatPresenterDate("2026-12-06T10:00:00Z"), "6 Dec 2026");
  assert.equal(formatPresenterDate(null), "unknown");
  assert.equal(formatPresenterDate("unknown"), "unknown");

  const groups = groupEarlierVideos([
    { filename: "cosmetic lk camera movement video + edits.mp4", date: "2026-12-06" },
    { filename: "cosmetic lk camera movement video + edits.mp4", date: "2026-12-08" },
    { filename: "cosmetic lk camera movement video + edits.mp4", date: "2026-12-08" },
    { filename: "serum_hook.mp4", date: null },
  ]);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0], {
    filename: "cosmetic lk camera movement video + edits.mp4",
    count: 3,
    datesSummary: "6 Dec 2026, 8 Dec 2026 ×2",
  });
  assert.deepEqual(groups[1], {
    filename: "serum_hook.mp4",
    count: 1,
    datesSummary: "unknown",
  });
});

test("ReportForecastCard meaning-coded badge tones match Estimate strength, Overlap, and Past-result adjustment", () => {
  const basePred = {
    id: "run-1",
    platform: "tiktok",
    status: "ok",
    p25: 5000,
    p50: 8200,
    p75: 14500,
    selectedPool: "competitor",
    selectedPoolSize: 40,
    competitorMatchTier: "product_category+content_type",
    noveltyRisk: "HIGH",
    calibrationFactor: 1.0,
  };
  const { rerender } = render(createElement(ReportForecastCard, {
    predictions: { tiktok: basePred },
    selectedPlatform: "tiktok",
    prediction: basePred,
    isLocked: false,
    forecastLocked: false,
  }));
  assert.equal(screen.getByTestId("estimate-strength-value").getAttribute("data-tone"), "green");
  assert.equal(screen.getByTestId("repetition-risk-value").getAttribute("data-tone"), "red");
  assert.equal(screen.getByTestId("calibration-adjustment-value").getAttribute("data-tone"), "neutral");

  const lowPred = { ...basePred, selectedPoolSize: 10, competitorMatchTier: "platform_only", noveltyRisk: "LOW", calibrationFactor: 1.15 };
  rerender(createElement(ReportForecastCard, {
    predictions: { tiktok: lowPred },
    selectedPlatform: "tiktok",
    prediction: lowPred,
    isLocked: false,
    forecastLocked: false,
  }));
  assert.equal(screen.getByTestId("estimate-strength-value").getAttribute("data-tone"), "red");
  assert.equal(screen.getByTestId("repetition-risk-value").getAttribute("data-tone"), "green");
  assert.equal(screen.getByTestId("calibration-adjustment-value").getAttribute("data-tone"), "info");
  assertNoUndefinedErrors();
});

test("ReportVerdictSection renders structured Presenters chips, grouped Earlier videos with Show all, and fallback", () => {
  const verdictProps = {
    reportData: { mustFixCount: 0, recommendedCount: 0, findings: [], quality: null },
    verdictView: { label: "Ready to post", tone: "pass" },
    verdictColors: { color: "var(--pass)", bg: "rgba(16,185,129,0.1)", border: "var(--pass)" },
    reportIsDegraded: false,
    degradedCount: 0,
    unavailableNames: [],
    unavailableReasons: {},
    intelligenceNotes: [],
    presenterNotes: [],
    repeatingPresenters: [
      {
        personId: "p-1",
        message: "Same presenter detected.",
        recentCount: 5,
        recentWindow: 5,
        inARow: 5,
        earlierVideos: [
          { filename: "clip_a.mp4", date: "2026-12-08" },
          { filename: "clip_a.mp4", date: "2026-12-08" },
          { filename: "clip_b.mp4", date: "2026-12-07" },
          { filename: "clip_c.mp4", date: "2026-12-06" },
          { filename: "clip_d.mp4", date: "2026-12-05" },
        ],
        detail: "Legacy detail string",
      },
    ],
  };

  const { rerender } = render(createElement(ReportVerdictSection, verdictProps));
  assert.equal(screen.getByTestId("presenter-seen-chip").textContent, "In 5 of your previous 5 videos");
  assert.equal(screen.getByTestId("presenter-streak-chip").textContent, "Previous 5 videos in a row");
  assert.equal(screen.getAllByTestId("presenter-earlier-row").length, 3);
  assert.ok(screen.getByTestId("presenter-show-all").textContent.includes("Show all (4)"));
  fireEvent.click(screen.getByTestId("presenter-show-all"));
  assert.equal(screen.getAllByTestId("presenter-earlier-row").length, 4);

  rerender(createElement(ReportVerdictSection, {
    ...verdictProps,
    repeatingPresenters: [
      { personId: "p-2", message: "Same presenter detected.", recentCount: 0, recentWindow: 0, inARow: 0, earlierVideos: [], detail: "Legacy detail string" },
    ],
  }));
  assert.equal(screen.getByTestId("presenter-fallback-detail").textContent, "Legacy detail string");
  assertNoUndefinedErrors();
});

test("GrowthTracker renders bottom fade only when > 3 rows exist on either tab", async () => {
  const makeMover = (i) => ({
    postId: `p-${i}`,
    competitor: `Brand ${i}`,
    platform: "tiktok",
    from: 100,
    to: 200 + i,
    absolute: 100 + i,
    fromAt: "2026-12-01T00:00:00Z",
    toAt: "2026-12-07T00:00:00Z",
    sparkline: [100, 200 + i],
    checkpoints: { "24h": 150, "72h": null, "7d": null, "30d": null },
  });

  installFetchMock([
    ["/api/dashboard/growth", {
      json: { postsWithHistory: 6, windows: { "7": [1, 2, 3, 4, 5, 6].map(makeMover) } },
    }],
    ["/api/dashboard/linked-posts", {
      json: {
        posts: [1, 2].map((i) => ({
          id: `lp-${i}`,
          platform: "tiktok",
          autoTracked: true,
          filename: `vid_${i}.mp4`,
          createdAt: "2026-12-01T00:00:00Z",
          p25: 1000,
          p50: 2000,
          p75: 3000,
          checkpoints: {},
          points: [],
        })),
      },
    }],
    ["/api/competitors/posts/refresh", { json: { maxItems: 30, maxUsd: 0.25 } }],
  ]);

  render(createElement(GrowthTracker, { meta: {} }));
  await waitFor(() => assert.equal(screen.getAllByTestId("growth-row").length, 6));
  assert.ok(screen.getByTestId("growth-scroll-fade"));

  fireEvent.click(screen.getByTestId("growth-tab-linked"));
  await waitFor(() => assert.equal(screen.getAllByTestId("growth-linked-row").length, 2));
  assert.equal(screen.queryByTestId("growth-linked-scroll-fade"), null);
  assertNoUndefinedErrors();
});

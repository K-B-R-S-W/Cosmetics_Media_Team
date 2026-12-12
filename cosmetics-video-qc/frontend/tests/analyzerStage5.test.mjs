import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import {
  setupDom,
  installFetchMock,
  assertNoUndefinedErrors,
  clearConsoleErrors,
} from "./support/dom.mjs";
import { formatUtcBucketToSriLanka, scoreTimingBuckets } from "../src/lib/timingBucket.js";
import { OPTIONAL_CHECKS } from "../src/lib/optionalChecks.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(HERE, "..", rel), "utf8");
const VECTORS = JSON.parse(
  fs.readFileSync(path.join(HERE, "..", "..", "shared", "test_vectors", "what_if_vectors.json"), "utf8"),
);

setupDom();
const { render, screen, fireEvent, waitFor, cleanup } = await import("@testing-library/react");
const GrowthTracker = (await import("../src/app/components/GrowthTracker.jsx")).default;
const WhatIfSimulator = (await import("../src/app/components/WhatIfSimulator.jsx")).default;
const { buildLinkedPostRows, classifyRangePosition } = await import("../src/app/api/dashboard/linked-posts/route.js");

beforeEach(() => {
  cleanup();
  clearConsoleErrors();
});
after(() => cleanup());

test("formatUtcBucketToSriLanka converts UTC buckets with half-hour shift and day rollover", () => {
  assert.equal(formatUtcBucketToSriLanka("Wednesday 20:00-21:00"), "Thu 01:30–02:30 (Sri Lanka time)");
  assert.equal(formatUtcBucketToSriLanka("Saturday 19:00-20:00"), "Sun 00:30–01:30 (Sri Lanka time)");
  assert.equal(formatUtcBucketToSriLanka("Monday 04:00-05:00"), "Mon 09:30–10:30 (Sri Lanka time)");
  assert.equal(formatUtcBucketToSriLanka("Thursday 18:00-19:00"), "Thu 23:30–00:30 (Sri Lanka time)");
  assert.equal(formatUtcBucketToSriLanka(""), null);
  assert.equal(formatUtcBucketToSriLanka("not a bucket"), null);
});

test("scoreTimingBuckets matches shared Python/JS parity vectors (0.90 to 1.10)", () => {
  for (const vec of VECTORS.timing_bucket_parity) {
    const actual = scoreTimingBuckets(vec.buckets, vec.min_sample);
    assert.equal(actual.length, vec.expected.length, vec.name);
    for (let i = 0; i < vec.expected.length; i += 1) {
      assert.equal(actual[i].bucket, vec.expected[i].bucket, vec.name);
      assert.equal(actual[i].sample_size, vec.expected[i].sample_size, vec.name);
      assert.equal(actual[i].percentile_vs_other_buckets, vec.expected[i].percentile_vs_other_buckets, vec.name);
      assert.equal(actual[i].timing_score, vec.expected[i].timing_score, vec.name);
      assert.match(actual[i].bucket_sri_lanka, /Sri Lanka time/);
    }
  }
});

test("buildLinkedPostRows excludes is_test and mismatched link_generation and classifies range position", () => {
  assert.equal(classifyRangePosition(5000, 3000, 8000), "within range");
  assert.equal(classifyRangePosition(9000, 3000, 8000), "above");
  assert.equal(classifyRangePosition(2000, 3000, 8000), "below");
  assert.equal(classifyRangePosition(0, 3000, 8000), null);

  const runs = [
    {
      id: "run-tt",
      job_id: "job-1",
      platform: "tiktok",
      p25_views: 3000,
      p50_views: 5000,
      p75_views: 8000,
      published_post_url: "https://www.tiktok.com/@a/video/1",
      post_linked_at: "2026-12-01T00:00:00Z",
      link_generation: 2,
      is_test: false,
    },
    {
      id: "run-yt",
      job_id: "job-1",
      platform: "youtube",
      p25_views: 1000,
      p50_views: 2000,
      p75_views: 4000,
      published_post_url: "https://youtube.com/shorts/abc",
      post_linked_at: "2026-12-01T00:00:00Z",
      link_generation: 1,
      is_test: false,
    },
    {
      id: "run-test",
      job_id: "job-2",
      platform: "tiktok",
      published_post_url: "https://www.tiktok.com/@a/video/2",
      link_generation: 1,
      is_test: true,
    },
  ];
  const actuals = [
    { prediction_run_id: "run-tt", link_generation: 1, checkpoint: "24h", actual_views: 99999 },
    { prediction_run_id: "run-tt", link_generation: 2, checkpoint: "24h", actual_views: 5200, observed_at: "2026-12-02T00:00:00Z" },
    { prediction_run_id: "run-tt", link_generation: 2, checkpoint: "72h", actual_views: 9200, observed_at: "2026-12-04T00:00:00Z" },
  ];
  const reports = new Map([["job-1", { filename: "serum_clip.mp4", createdAt: "2026-11-30T10:00:00Z" }]]);

  const rows = buildLinkedPostRows(runs, actuals, reports);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].filename, "serum_clip.mp4");
  assert.equal(rows[0].autoTracked, true);
  assert.equal(rows[0].checkpoints["24h"].views, 5200);
  assert.equal(rows[0].checkpoints["24h"].rangePosition, "within range");
  assert.equal(rows[0].checkpoints["72h"].rangePosition, "above");
  assert.equal(rows[0].checkpoints["7d"], null);
  assert.equal(rows[1].autoTracked, false);
});

test("GrowthTracker renders both tabs, honest competitor span/stale labels, and opens solid dialog for linked post", async () => {
  const oldDate = new Date(Date.now() - 20 * 24 * 3600 * 1000).toISOString();
  const prevDate = new Date(Date.now() - 21.2 * 24 * 3600 * 1000).toISOString();
  installFetchMock([
    ["/api/dashboard/growth", {
      json: {
        postsWithHistory: 1,
        windows: {
          "7": [{
            postId: "p1",
            competitor: "Blushme",
            platform: "tiktok",
            from: 100,
            to: 250,
            absolute: 150,
            fromAt: prevDate,
            toAt: oldDate,
            sparkline: [100, 250],
            checkpoints: { "24h": 250, "72h": null, "7d": null, "30d": null },
          }],
        },
      },
    }],
    ["/api/dashboard/linked-posts", {
      json: {
        posts: [
          {
            id: "run-1",
            platform: "tiktok",
            autoTracked: true,
            filename: "glow_serum.mp4",
            createdAt: "2026-12-01T00:00:00Z",
            p25: 3000,
            p50: 5000,
            p75: 8000,
            checkpoints: {
              "24h": { views: 4500, rangePosition: "within range" },
              "72h": null,
              "7d": null,
              "30d": null,
            },
            points: [{ captured_at: "2026-12-02T00:00:00Z", views: 4500, source: "on_time" }],
          },
          {
            id: "run-2",
            platform: "facebook",
            autoTracked: false,
            filename: "glow_serum.mp4",
            createdAt: "2026-12-01T00:00:00Z",
            p25: 1000,
            p50: 2000,
            p75: 3500,
            checkpoints: {},
            points: [],
          },
        ],
      },
    }],
    ["/api/competitors/posts/refresh", { json: { maxItems: 30, maxUsd: 0.25 } }],
  ]);

  render(createElement(GrowthTracker, { meta: {} }));
  await waitFor(() => assert.ok(screen.getByTestId("growth-row-span")));
  assert.match(screen.getByTestId("growth-row-span").textContent, /over 1\.2 days/);
  assert.match(screen.getByTestId("growth-row-span").textContent, /shorter than 7d window/);
  assert.match(screen.getByTestId("growth-row-span").textContent, /last read/);

  fireEvent.click(screen.getByTestId("growth-tab-linked"));
  await waitFor(() => assert.equal(screen.getAllByTestId("growth-linked-row").length, 2));
  assert.ok(screen.getByTestId("growth-linked-untracked").textContent.includes("Linked - not tracked automatically"));
  assert.ok(screen.getByTestId("growth-linked-chip-24h").textContent.includes("within range"));

  fireEvent.click(screen.getAllByTestId("growth-linked-row")[0]);
  await waitFor(() => assert.ok(screen.getByTestId("growth-dialog")));
  assert.ok(screen.getByTestId("growth-dialog-forecast-band").textContent.includes("3,000"));
  assert.ok(screen.getByTestId("growth-forecast-band"));

  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => assert.ok(!screen.queryByTestId("growth-dialog")));
  assertNoUndefinedErrors();
});

test("WhatIfSimulator hides planner tab in report mode, uses Estimate strength, Sri Lanka time, and single skipped-formats line", async () => {
  installFetchMock([
    ["/api/what-if?platform=", {
      json: {
        success: true,
        talentOptions: [],
        timingWindows: [
          {
            weekday: "Wednesday",
            hour: 20,
            bucket: "Wednesday 20:00-21:00",
            bucket_sri_lanka: "Thu 01:30–02:30 (Sri Lanka time)",
            sample_size: 8,
            timing_score: 1.1,
          },
        ],
      },
    }],
    ["/api/what-if", {
      json: {
        success: true,
        baseline: {
          dataStatus: "ok",
          platform: "tiktok",
          contentType: "product",
          productCategory: "skincare",
          p25: 5000,
          p50: 8000,
          p75: 14000,
          ownMatchTier: "no_data",
          competitorMatchTier: "product_category+content_type",
          ownPoolSize: 0,
          competitorPoolSize: 35,
          selectedPool: "competitor",
          selectedPoolSize: 35,
          minSample: 10,
          sampleLabel: "Based on 35 real tiktok posts.",
        },
        scenarios: [
          {
            scenario_name: "Deploy on instagram",
            scenario_type: "platform",
            data_status: "ok",
            baseline_range: { p25: 5000, p50: 8000, p75: 14000 },
            target_range: { p25: 2000, p50: 3500, p75: 6000 },
            target_pool_size: 25,
            comparison_label: "Different audience size, not a gain",
            narrative: "Both ranges include the same adjustments, so they are directly comparable.",
          },
          {
            scenario_name: "Shift Format to testimonial",
            scenario_type: "format",
            data_status: "no_data_for_format",
            new_val: "testimonial",
            reason: "No data for this format",
          },
          {
            scenario_name: "Shift Format to trend",
            scenario_type: "format",
            data_status: "no_data_for_format",
            new_val: "trend",
            reason: "No data for this format",
          },
        ],
        assumptions: [],
      },
    }],
  ]);

  render(createElement(WhatIfSimulator, {
    mode: "video_linked",
    jobId: "job-1",
    baseContext: { platform: "tiktok", contentType: "product", productCategory: "skincare" },
  }));

  await waitFor(() => assert.ok(screen.getByTestId("whatif-estimate-strength")));
  assert.ok(!screen.queryByText("Pre-Production Planner"));
  assert.match(screen.getByTestId("timing-data-note").textContent, /Thu 01:30–02:30 \(Sri Lanka time\)/);
  assert.equal(screen.getByTestId("whatif-estimate-strength").textContent, "High");
  assert.ok(!screen.queryByTestId("scenario-format-not-enough"));
  assert.match(
    screen.getByTestId("whatif-skipped-formats").textContent,
    /Not enough real posts to compare: Testimonial, Trend\./,
  );
  assert.match(
    screen.getByTestId("platform-shift-note").textContent,
    /Both ranges include the same adjustments, so they are directly comparable\./,
  );
  assertNoUndefinedErrors();
});

test("Optional checks hint names all four platforms and page markup has Stage 5 timeline and Run details separation", () => {
  const dur = OPTIONAL_CHECKS.find((c) => c.id === "duration_limit");
  assert.ok(dur);
  assert.match(dur.hint, /TikTok \(60s\)/);
  assert.match(dur.hint, /Instagram \(90s\)/);
  assert.match(dur.hint, /Facebook \(90s\)/);
  assert.match(dur.hint, /YouTube Shorts \(60s\)/);

  const pageSrc = read("src/app/analyzer/page.jsx");
  assert.doesNotMatch(pageSrc, /optional-checks-hint/);
  assert.match(pageSrc, /data-testid="timeline-chevron"/);
  assert.match(pageSrc, /Show \$\{reportData\.videoEvents/);
  assert.match(pageSrc, /data-testid="run-details-card"/);
  assert.match(pageSrc, /noPrompt \? "-" : row\.promptVersion === "unknown" \? "prompt not recorded" : `prompt \$\{row\.promptVersion\}`/);
});

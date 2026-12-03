import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  REUSED_OUTCOME_CLASSES,
  buildScanDetailsModel,
  competitorScanOutcome,
  formatScanDetailsAsText,
  redactSensitiveText,
} from "../src/lib/competitorScanDetails.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND = path.resolve(HERE, "..");

test("competitorScanOutcome maps tones, chips, cost and duration for organic and profile scans", () => {
  const cleanPosts = competitorScanOutcome({
    runType: "competitor_posts",
    startedAt: "2026-12-03T10:00:00Z",
    finishedAt: "2026-12-03T10:01:25Z",
    costUsd: 0.042,
    results: [
      { competitor: "Spa Ceylon", platform: "instagram", posts_added: 5, ads_added: 0, skipped: false, error: null },
      { competitor: "Janet", platform: "tiktok", posts_added: 2, ads_added: 0, skipped: false, error: null },
    ],
  });
  assert.equal(cleanPosts.cardTone, "succeeded");
  assert.equal(cleanPosts.legacyTone, "green");
  assert.equal(cleanPosts.title, "Scan complete");
  assert.equal(cleanPosts.sentence, "Scan finished: 7 new posts, 0 targets failed.");
  assert.deepEqual(cleanPosts.chips, ["7 new posts", "Apify $0.0420", "1:25 elapsed"]);
  assert.equal(cleanPosts.costText, "Apify cost: $0.0420");

  const creditStop = competitorScanOutcome({
    runType: "competitor_posts",
    stoppedReason: "apify_credit_exhausted",
    results: [
      { competitor: "One", platform: "instagram", posts_added: 3, error: null },
      { competitor: "Two", platform: "tiktok", posts_added: 0, error: "quota" },
    ],
  });
  assert.equal(creditStop.cardTone, "partial");
  assert.equal(creditStop.legacyTone, "amber");
  assert.equal(creditStop.title, "Apify credit exhausted");
  assert.equal(creditStop.icon, "alert");

  const cancelled = competitorScanOutcome({
    runType: "competitor_posts",
    cancelled: true,
    results: [{ competitor: "One", platform: "instagram", posts_added: 3, error: null }],
  });
  assert.equal(cancelled.cardTone, "cancelled");
  assert.equal(cancelled.legacyTone, "neutral");
  assert.equal(cancelled.title, "Scan stopped");

  const profiles = competitorScanOutcome({
    runType: "competitor_profiles",
    costUsd: 0.1234,
    startedAt: "2026-12-03T10:00:00Z",
    finishedAt: "2026-12-03T10:00:40Z",
    results: [
      { competitor: "Spa Ceylon", platform: "youtube", kind: "profile", status: "ok", followers: 661000 },
      { competitor: "Janet", platform: "instagram", kind: "profile", status: "empty", followers: null },
      { competitor: "Broken", platform: "tiktok", kind: "profile", status: "error", error: "timeout" },
      { competitor: "Skipped", platform: "facebook", kind: "profile", status: "skipped", skipped: true },
    ],
  });
  assert.equal(profiles.cardTone, "partial");
  assert.equal(profiles.chips.length, 4);
  assert.deepEqual(profiles.chips, ["1 updated", "1 failed", "1 hidden", "1 skipped"]);
});

test("buildScanDetailsModel merges brand case/whitespace, orders problems first, and collapses no-change rows", () => {
  const scan = {
    runType: "competitor_posts",
    costUsd: 0.05,
    results: [
      { competitor: "Zeta", platform: "instagram", posts_added: 0, error: null },
      { competitor: "Alpha  Care", platform: "tiktok", posts_added: 4, error: null },
      { competitor: "alpha care", platform: "instagram", posts_added: 0, error: "Bearer secret_abc https://apify.com/billing" },
      { competitor: "Beta", platform: "youtube", posts_added: 2, error: null },
      { competitor: "Beta", platform: "facebook", posts_added: 0, skipped: true, reason: "already snapshotted today" },
    ],
  };

  const defaultModel = buildScanDetailsModel(scan);
  assert.equal(defaultModel.activeFilter, "problems");
  assert.deepEqual(defaultModel.counts, { all: 5, problems: 2, updated: 2, no_change: 1 });
  assert.equal(defaultModel.groups.length, 2);
  assert.equal(defaultModel.groups[0].key, "alpha care");
  assert.equal(defaultModel.groups[1].key, "beta");

  const allModel = buildScanDetailsModel(scan, { filter: "all" });
  assert.equal(allModel.groups.length, 2);
  assert.equal(allModel.groups[0].brand, "Alpha Care");
  assert.equal(allModel.groups[0].rows[0].status, "failed");
  assert.equal(allModel.groups[0].rows[1].status, "ok");
  assert.equal(allModel.collapsedCount, 1);
  assert.equal(allModel.collapsedLabel, "1 profile with no new posts");
  assert.equal(allModel.collapsedGroups[0].brand, "Zeta");

  const noChangeModel = buildScanDetailsModel(scan, { filter: "no_change" });
  assert.equal(noChangeModel.groups.length, 1);
  assert.equal(noChangeModel.collapsedCount, 0);
});

test("buildScanDetailsModel handles 0, 1 and 61 rows with missing fields safely", () => {
  const empty = buildScanDetailsModel({ results: [] });
  assert.equal(empty.counts.all, 0);
  assert.equal(empty.groups.length, 0);

  const sparse = buildScanDetailsModel({ results: [{}] });
  assert.equal(sparse.counts.all, 1);
  assert.equal(sparse.collapsedGroups[0].brand, "Unknown target");

  const manyRows = Array.from({ length: 61 }, (_, i) => ({
    competitor: `Brand ${String(i + 1).padStart(2, "0")}`,
    platform: ["instagram", "tiktok", "youtube", "facebook"][i % 4],
    kind: "profile",
    status: i === 0 ? "error" : i < 5 ? "empty" : "ok",
    followers: i < 5 ? null : 1000 + i * 50,
    error: i === 0 ? "API_KEY=secret123 https://apify.com/run/1" : null,
  }));
  const many = buildScanDetailsModel({ runType: "competitor_profiles", results: manyRows }, { filter: "all" });
  assert.equal(many.counts.all, 61);
  assert.equal(many.counts.problems, 1);
  assert.equal(many.counts.updated, 56);
  assert.equal(many.counts.no_change, 4);
  assert.equal(many.groups[0].rows[0].status, "failed");
  assert.equal(many.collapsedCount, 4);
});

test("formatScanDetailsAsText and redactSensitiveText remove links and secrets", () => {
  assert.equal(
    redactSensitiveText("Bearer tok_12345 API_KEY=xyz sk-1234567890 https://apify.com/billing"),
    "Bearer [redacted] API_KEY=[redacted] sk-[redacted] [link]",
  );

  const scan = {
    runType: "competitor_posts",
    costUsd: 0.015,
    results: [
      { competitor: "Glow", platform: "instagram", posts_added: 3, error: null },
      { competitor: "Glow", platform: "tiktok", posts_added: 0, error: "See https://apify.com/billing TOKEN=abc123" },
    ],
  };
  const outcome = competitorScanOutcome(scan);
  const model = buildScanDetailsModel(scan, { filter: "all" });
  const text = formatScanDetailsAsText(model, outcome);
  assert.match(text, /Glow/);
  assert.match(text, /Instagram: 3 new posts/);
  assert.match(text, /TikTok: Failed/);
  assert.match(text, /Apify cost: \$0\.0150/);
  assert.doesNotMatch(text, /https?:\/\//);
  assert.doesNotMatch(text, /abc123/);
});

test("every reused .tr-outcome-* and .tr-btn* class exists in globals.css", () => {
  const css = fs.readFileSync(path.join(FRONTEND, "src", "app", "globals.css"), "utf8");
  for (const className of REUSED_OUTCOME_CLASSES) {
    assert.match(
      css,
      new RegExp(`\\.${className}\\b`),
      `expected .${className} to be defined in src/app/globals.css`,
    );
  }
});

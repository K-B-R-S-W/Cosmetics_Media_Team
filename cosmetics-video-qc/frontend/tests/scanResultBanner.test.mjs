import test from "node:test";
import assert from "node:assert/strict";

import {
  redactLinks,
  scanDetailLines,
  scanResultSummary,
} from "../src/lib/competitorPosts.js";

const results = [
  { competitor: "One", platform: "instagram", posts_added: 3, ads_added: 0, skipped: false, error: null },
  { competitor: "Two", platform: "tiktok", posts_added: 0, ads_added: 0, skipped: false, error: "fetch failed" },
];

test("a clean scan is green and uses the requested wording", () => {
  const summary = scanResultSummary({ results: [results[0]] });
  assert.equal(summary.tone, "green");
  assert.equal(summary.text, "Scan finished: 3 new posts, 0 targets failed.");
});

test("a partial failure is amber and counts the failed targets", () => {
  const summary = scanResultSummary({ results });
  assert.equal(summary.tone, "amber");
  assert.equal(summary.text, "Scan finished: 3 new posts, 1 target failed.");
});

test("the quota stop has its own exact message", () => {
  const summary = scanResultSummary({ results, stoppedReason: "apify_credit_exhausted" });
  assert.equal(summary.tone, "amber");
  assert.equal(
    summary.text,
    "Apify credit is used up. The remaining accounts were skipped. Add credit or wait for the monthly reset.",
  );
});

test("a user-cancelled scan says the collected posts are kept", () => {
  const summary = scanResultSummary({ results, cancelled: true });
  assert.equal(summary.tone, "neutral");
  assert.equal(summary.text, "Scan stopped. 3 new posts kept.");
});

test("per-target details are plain text and redact billing URLs", () => {
  const lines = scanDetailLines({
    results: [{ ...results[1], error: "See https://apify.com/billing for details" }],
  });
  assert.match(lines[0], /Two \(tiktok\)/);
  assert.match(lines[0], /\[link\]/);
  assert.doesNotMatch(lines[0], /https?:\/\//);
  assert.equal(redactLinks("https://example.com/x"), "[link]");
});

const profileResults = [
  { competitor: "One", platform: "youtube", kind: "profile", status: "ok", followers: 1000 },
  { competitor: "Two", platform: "facebook", kind: "profile", status: "ok", followers: 2000 },
];

test("a clean profiles refresh is green and says profiles, not posts", () => {
  const summary = scanResultSummary({ runType: "competitor_profiles", results: profileResults });
  assert.equal(summary.tone, "green");
  assert.equal(summary.text, "Followers refreshed: 2 updated.");
});

test("hidden counts and failures turn the profiles banner amber", () => {
  const summary = scanResultSummary({
    runType: "competitor_profiles",
    results: [
      profileResults[0],
      { competitor: "Hidden", platform: "instagram", kind: "profile", status: "empty", followers: null },
      { competitor: "Broken", platform: "tiktok", kind: "profile", status: "error", error: "timeout" },
    ],
  });
  assert.equal(summary.tone, "amber");
  assert.match(summary.text, /1 updated/);
  assert.match(summary.text, /1 hidden count/);
  assert.match(summary.text, /1 failed/);
});

test("a profiles quota stop is amber and keeps the skipped count", () => {
  const summary = scanResultSummary({
    runType: "competitor_profiles",
    results: [profileResults[0], { ...profileResults[1], status: "skipped", skipped: true, reason: "skipped after an Apify quota/credit error" }],
    stoppedReason: "apify_credit_exhausted",
    skippedTargets: 1,
  });
  assert.equal(summary.tone, "amber");
  assert.match(summary.text, /^Apify credit is used up\. 1 profiles refreshed; 1 skipped\./);
});

test("a stopped profiles refresh is neutral and detail lines include the cost, never a URL", () => {
  const scan = {
    runType: "competitor_profiles",
    cancelled: true,
    costUsd: 0.012,
    results: [
      profileResults[0],
      { competitor: "Two", platform: "facebook", kind: "profile", status: "skipped", skipped: true, reason: "skipped because the scan was stopped" },
    ],
  };
  const summary = scanResultSummary(scan);
  assert.equal(summary.tone, "neutral");
  assert.match(summary.text, /Refresh stopped\. 1 profiles refreshed, 1 skipped\./);
  const lines = scanDetailLines(scan);
  assert.match(lines[0], /1,000 followers/);
  assert.match(lines[1], /skipped/);
  assert.equal(lines[2], "Apify cost: $0.0120");
  assert.doesNotMatch(lines.join("\n"), /https?:\/\//);
});


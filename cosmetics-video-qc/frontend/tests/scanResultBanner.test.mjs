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
  assert.equal(summary.text, "Scan finished: 3 new posts, 1 targets failed.");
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

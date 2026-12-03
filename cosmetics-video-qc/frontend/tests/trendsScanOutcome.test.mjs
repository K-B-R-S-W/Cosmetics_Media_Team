/**
 * A2: after a scan ends, the page reports a human outcome card.
 *
 * The pure mapper is the single place that decides tone, title, sentence, chips and
 * the safe raw text behind Details. These tests pin every mapping and the safety
 * rules (no throw, no tokens, bounded raw text). Static assertions pin the page
 * wiring; the browser behaviour is covered by e2e/trends-scan-outcome-card.spec.mjs.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { scanOutcome } from "../src/lib/trends/progress.js";
import { SCAN_PROGRESS_POLL_MS } from "../src/lib/trends/constants.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PAGE = path.join(ROOT, "src/app/trends/page.jsx");
const CARD = path.join(ROOT, "src/app/trends/ScanOutcomeCard.jsx");
const read = (file) => fs.readFileSync(file, "utf8");

test("the status poll is 3 s and stops when no scan is active", () => {
  const source = read(PAGE);
  assert.equal(SCAN_PROGRESS_POLL_MS, 3000);
  assert.match(source, /if \(!activeScanId\) return undefined;/);
  assert.match(source, /setInterval\(\(\) => \{\s*loadScanStatus\(\);\s*\}, SCAN_PROGRESS_POLL_MS\)/);
  assert.equal(/}, 5000\)/.test(source), false);
});

test("a present -> gone transition reloads the items exactly once", () => {
  const source = read(PAGE);
  assert.match(source, /const previousScanRef = useRef\(null\)/);
  assert.match(source, /if \(!previous \|\| current\) return;/);
  const effect = source.slice(
    source.indexOf("const previousScanRef"),
    source.indexOf("const latest = useMemo"),
  );
  assert.match(effect, /loadItems\(\)/);
  assert.equal(/load\(\)/.test(effect.replace(/loadItems\(\)/g, "")), false);
});

test("there is no item polling anywhere", () => {
  const source = read(PAGE);
  const intervals = source.match(/setInterval\(/g) || [];
  assert.equal(intervals.length, 1, "only the status poll may use an interval");
  const poll = source.slice(source.indexOf("setInterval("), source.indexOf("SCAN_PROGRESS_POLL_MS", source.indexOf("setInterval(")));
  assert.match(poll, /loadScanStatus/);
  assert.equal(/loadItems/.test(poll), false);
});

test("the page renders the outcome card and keeps its test ids", () => {
  const page = read(PAGE);
  const card = read(CARD);
  assert.match(page, /setScanOutcomeNotice\(scanOutcome\(latestRun\)\)/);
  assert.match(page, /<ScanOutcomeCard/);
  assert.match(card, /data-testid="trends-scan-outcome"/);
  assert.match(card, /data-testid="trends-scan-outcome-dismiss"/);
  assert.match(card, /aria-label="Dismiss scan outcome"/);
  assert.match(card, /role=\{role\}/);
  assert.match(card, /outcome\.tone === "failed" \? "alert" : "status"/);
});

test("a successful scan is green with the real new count", () => {
  const outcome = scanOutcome({
    status: "succeeded",
    items_kept: 7,
    items_found: 9,
    started_at: "2026-12-03T10:00:00Z",
    finished_at: "2026-12-03T10:01:05Z",
  });

  assert.equal(outcome.tone, "succeeded");
  assert.equal(outcome.title, "Scan complete");
  assert.equal(outcome.sentence, "7 new reels are in Latest Trends.");
  assert.deepEqual(outcome.chips, ["7 new", "9 found", "1:05 elapsed"]);
  assert.equal(outcome.canRetry, false);
  assert.equal(outcome.raw, null);
  assert.equal(outcome.icon, "check");
});

test("one new reel is singular and no count falls back honestly", () => {
  assert.equal(
    scanOutcome({ status: "succeeded", items_kept: 1 }).sentence,
    "1 new reel is in Latest Trends.",
  );
  assert.equal(
    scanOutcome({ status: "succeeded", items_kept: 0 }).sentence,
    "The scan finished with no new reels.",
  );
  assert.equal(scanOutcome({ status: "succeeded" }).sentence, "Scan finished.");
});

test("a partial-collection note is amber and points to the next scan", () => {
  const outcome = scanOutcome({
    status: "succeeded",
    items_kept: 97,
    error_msg: "Collected 97 of 120 reels before the time limit",
  });

  assert.equal(outcome.tone, "partial");
  assert.equal(outcome.title, "Partly finished");
  assert.equal(outcome.sentence, "The rest are picked up by the next scan.");
  assert.deepEqual(outcome.chips, ["97 new", "97 collected", "120 planned"]);
  assert.equal(outcome.raw, "Collected 97 of 120 reels before the time limit");
  assert.equal(outcome.canRetry, false);
  assert.equal(outcome.icon, "clock");
});

test("a saving-budget stop is also amber, with saved/planned chips", () => {
  const outcome = scanOutcome({
    status: "succeeded",
    items_kept: 4,
    error_msg:
      "Saved 0 of 4 reels before the time limit. The rest are picked up by the next scan.",
  });

  assert.equal(outcome.tone, "partial");
  assert.equal(outcome.title, "Partly finished");
  assert.equal(outcome.sentence, "The rest are picked up by the next scan.");
  assert.deepEqual(outcome.chips, ["4 new", "0 saved", "4 planned"]);
});

test("a partial status with no note still says the rest is picked up", () => {
  const outcome = scanOutcome({ status: "partial", items_kept: 5 });
  assert.equal(outcome.tone, "partial");
  assert.equal(outcome.title, "Partly finished");
  assert.equal(outcome.sentence, "The scan finished part of its work. The rest is picked up by the next scan.");
});

test("known failed errors map to plain language and keep raw details", () => {
  const cases = [
    [
      "Apify call stalled: actor=clockworks/tiktok-scraper phase=run-poll after 95s",
      /TikTok took too long to answer/,
    ],
    ["Apify run ended TIMED-OUT", /TikTok took too long to answer/],
    [
      "Your remaining usage of $0.000038 this billing cycle isn't enough for this run",
      /Apify account is out of credit/,
    ],
    ["Worker stopped before the scan finished", /worker stopped before it could finish/i],
    ["Scan timed out while saving", /ran out of time while saving/],
    [
      "The worker did not start after 3 attempts. Check the Fly machine, then re-queue the work.",
      /worker did not start/i,
    ],
    ["Fly API rejected the token (HTTP 401)", /worker did not start/i],
  ];

  for (const [raw, sentence] of cases) {
    const outcome = scanOutcome({ status: "failed", error_msg: raw });
    assert.equal(outcome.tone, "failed");
    assert.equal(outcome.title, "Scan failed");
    assert.match(outcome.sentence, sentence, raw);
    assert.equal(outcome.raw, raw);
    assert.equal(outcome.canRetry, true);
    assert.equal(outcome.icon, "alert");
  }
});

test("an unknown failure uses a generic sentence and keeps the raw text", () => {
  const outcome = scanOutcome({ status: "failed", error_msg: "Something exploded" });
  assert.equal(outcome.tone, "failed");
  assert.match(outcome.sentence, /did not finish/i);
  assert.doesNotMatch(outcome.sentence, /Something exploded/);
  assert.equal(outcome.raw, "Something exploded");
});

test("a cancellation is neutral and can be tried again", () => {
  const outcome = scanOutcome({
    status: "cancelled",
    error_msg: "Cancelled by owner@example.com",
  });
  assert.equal(outcome.tone, "cancelled");
  assert.equal(outcome.title, "Scan cancelled");
  assert.equal(outcome.sentence, "The scan was cancelled before it finished.");
  assert.equal(outcome.canRetry, true);
  assert.equal(outcome.icon, "slash");
  assert.equal(outcome.raw, "Cancelled by owner@example.com");
});

test("null, empty and unknown statuses do not render an outcome", () => {
  assert.equal(scanOutcome(null), null);
  assert.equal(scanOutcome(undefined), null);
  assert.equal(scanOutcome("not a run"), null);
  assert.equal(scanOutcome({}), null);
  assert.equal(scanOutcome({ status: "running" }), null);
});

test("the raw text is bounded and ends with an ellipsis", () => {
  const outcome = scanOutcome({
    status: "failed",
    error_msg: "x".repeat(5000),
  });
  assert.ok(outcome.raw.length <= 1200);
  assert.match(outcome.raw, /…$/);
});

test("the raw text never carries a bearer token, key, token or secret", () => {
  const outcome = scanOutcome({
    status: "failed",
    error_msg:
      "Authorization: Bearer sk-abcdefghijklmnop API_KEY=supersecret APIFY_API_TOKEN=apify_secret",
  });
  assert.doesNotMatch(outcome.raw, /abcdefghijklmnop|supersecret|apify_secret/);
  assert.match(outcome.raw, /\[redacted\]/);
});

test("the mapper never throws on a hostile object", () => {
  const hostile = {
    get status() {
      throw new Error("boom");
    },
  };
  const outcome = scanOutcome(hostile);
  assert.equal(outcome.tone, "failed");
  assert.match(outcome.sentence, /could not be read/i);
});

test("starting a new scan clears the previous outcome", () => {
  const source = read(PAGE);
  const runScan = source.slice(source.indexOf("async function runScan"), source.indexOf("async function cancelScan"));
  assert.match(runScan, /setScanOutcomeNotice\(null\)/);
});

/**
 * A2: after a scan ends, the grid reloads ONCE and the page reports the real outcome.
 *
 * Static + pure assertions: the actual browser flow is covered by
 * e2e/trends-scan-progress.spec.mjs. What is pinned here is the contract that is easy
 * to break silently:
 *   * the status poll is 3 s and only while a scan is active;
 *   * a present -> gone transition triggers exactly one items read;
 *   * a failed/cancelled run shows its error_msg instead of a success;
 *   * there is NO item polling.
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
const read = (file) => fs.readFileSync(file, "utf8");

test("the status poll is 3 s and stops when no scan is active", () => {
  const source = read(PAGE);
  assert.equal(SCAN_PROGRESS_POLL_MS, 3000);
  assert.match(source, /if \(!activeScanId\) return undefined;/);
  assert.match(source, /setInterval\(\(\) => \{\s*loadScanStatus\(\);\s*\}, SCAN_PROGRESS_POLL_MS\)/);
  // The old 5 s poll is gone.
  assert.equal(/}, 5000\)/.test(source), false);
});

test("a present -> gone transition reloads the items exactly once", () => {
  const source = read(PAGE);
  // The effect remembers the previous id and only fires on a real transition.
  assert.match(source, /const previousScanRef = useRef\(null\)/);
  assert.match(source, /if \(!previous \|\| current\) return;/);
  // It calls the ONE items loader, not the full page load (no skeleton, no estimate).
  const effect = source.slice(
    source.indexOf("const previousScanRef"),
    source.indexOf("const latest = useMemo"),
  );
  assert.match(effect, /loadItems\(\)/);
  assert.equal(/load\(\)/.test(effect.replace(/loadItems\(\)/g, "")), false);
});

test("there is no item polling anywhere", () => {
  const source = read(PAGE);
  // The only setInterval in the page is the scan STATUS poll.
  const intervals = source.match(/setInterval\(/g) || [];
  assert.equal(intervals.length, 1, "only the status poll may use an interval");
  const poll = source.slice(source.indexOf("setInterval("), source.indexOf("SCAN_PROGRESS_POLL_MS", source.indexOf("setInterval(")));
  assert.match(poll, /loadScanStatus/);
  assert.equal(/loadItems/.test(poll), false);
});

test("the outcome notice shows the run's error_msg, never a success, when it failed", () => {
  const source = read(PAGE);
  assert.match(source, /setScanOutcomeNotice\(scanOutcome\(latestRun\)\)/);
  assert.match(source, /data-testid="trends-scan-outcome"/);

  // The pure function is the single place that decides the wording.
  const failed = scanOutcome({ status: "failed", error_msg: "Apify run ended TIMED-OUT" });
  assert.match(failed.text, /TIMED-OUT/);
  assert.equal(failed.tone, "warn");
  assert.doesNotMatch(failed.text, /new reel/);

  const cancelled = scanOutcome({ status: "cancelled", error_msg: "Cancelled by the owner." });
  assert.match(cancelled.text, /Cancelled by the owner/);

  const succeeded = scanOutcome({ status: "succeeded", items_kept: 7 });
  assert.equal(succeeded.text, "Done - 7 new reels");
  assert.equal(succeeded.tone, "ok");
});

test("a succeeded run with a partial-collection note shows the note plainly", () => {
  const partial = scanOutcome({
    status: "succeeded",
    items_kept: 97,
    error_msg: "Collected 97 of 120 reels before the time limit",
  });
  assert.equal(partial.tone, "ok");
  assert.match(partial.text, /Collected 97 of 120 reels before the time limit/);
  assert.notEqual(partial.text, "Done - 97 new reels");

  // A saving-budget note in the same field is shown too, never hidden as success.
  const saved = scanOutcome({
    status: "succeeded",
    items_kept: 4,
    error_msg: "Saved 0 of 4 reels before the time limit. The rest are picked up by the next scan.",
  });
  assert.match(saved.text, /Saved 0 of 4 reels/);
});

test("starting a new scan clears the previous outcome", () => {
  const source = read(PAGE);
  const runScan = source.slice(source.indexOf("async function runScan"), source.indexOf("async function cancelScan"));
  assert.match(runScan, /setScanOutcomeNotice\(null\)/);
});

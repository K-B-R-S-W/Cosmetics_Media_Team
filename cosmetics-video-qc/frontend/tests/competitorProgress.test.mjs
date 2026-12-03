import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_SCRAPER_HARD_TIMEOUT_SEC,
  PROGRESS_DONE_PERCENT,
  PROGRESS_SAVING_PERCENT,
  PROGRESS_SCANNING_CEILING,
  REUSED_PROGRESS_CLASSES,
  competitorProgressPercent,
  competitorScanProgress,
  elapsedSeconds,
  formatElapsed,
  pastScraperHardDeadline,
} from "../src/lib/competitorProgress.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND = path.resolve(HERE, "..");
const BACKEND = path.resolve(FRONTEND, "..", "backend");

test("competitorProgressPercent uses honest bounds and null for unknown", () => {
  assert.equal(competitorProgressPercent("queued"), null);
  assert.equal(competitorProgressPercent("starting"), null);
  assert.equal(competitorProgressPercent("scanning", { done: null, total: 17 }), null);
  assert.equal(competitorProgressPercent("scanning", { done: 7, total: 0 }), null);
  assert.equal(competitorProgressPercent("scanning", { done: -1, total: 17 }), null);
  assert.equal(competitorProgressPercent("scanning", { done: 0, total: 17 }), 0);
  assert.equal(competitorProgressPercent("scanning", { done: 7, total: 17 }), 39);
  assert.equal(competitorProgressPercent("scanning", { done: 17, total: 17 }), 95);
  assert.equal(competitorProgressPercent("scanning", { done: 25, total: 17 }), 95);
  assert.equal(competitorProgressPercent("saving"), 97);
  assert.equal(competitorProgressPercent("done"), 100);
});

test("competitorScanProgress maps queued, scanning, null fallback, stopping and followers refresh", () => {
  const queued = competitorScanProgress({ status: "queued", runType: "competitor_posts" });
  assert.equal(queued.phase, "queued");
  assert.equal(queued.indeterminate, true);
  assert.equal(queued.percent, null);
  assert.equal(queued.isFollowers, false);

  const nullFallback = competitorScanProgress({
    status: "running",
    runType: "competitor_posts",
    progress: { phase: null, done: null, total: null, label: null },
  });
  assert.equal(nullFallback.phase, "starting");
  assert.equal(nullFallback.indeterminate, true);
  assert.equal(nullFallback.percent, null);
  assert.equal(nullFallback.countText, null);

  const scanning = competitorScanProgress({
    status: "running",
    runType: "competitor_posts",
    cancelRequested: true,
    progress: {
      phase: "scanning",
      done: 7,
      total: 17,
      label: "Glow Beauty · Instagram",
    },
  });
  assert.equal(scanning.phase, "scanning");
  assert.equal(scanning.percent, 39);
  assert.equal(scanning.indeterminate, false);
  assert.equal(scanning.countText, "Scanned 7 of 17 profiles");
  assert.equal(scanning.currentLabel, "Glow Beauty · Instagram");
  assert.equal(scanning.stopping, true);
  assert.equal(scanning.title, "Stopping competitor scan");

  const followers = competitorScanProgress({
    status: "running",
    runType: "competitor_profiles",
    progress: {
      phase: "scanning",
      done: 4,
      total: 10,
      label: "Spa Ceylon · TikTok",
    },
  });
  assert.equal(followers.isFollowers, true);
  assert.equal(followers.percent, 38);
  assert.equal(followers.countText, "Refreshed 4 of 10 profiles");
  assert.equal(followers.steps[2].label, "Refreshing followers");
  assert.equal(followers.title, "Refreshing follower counts");
});

test("elapsedSeconds, formatElapsed and pastScraperHardDeadline behave honestly", () => {
  assert.equal(elapsedSeconds({ status: "queued", startedAt: "2026-12-03T00:00:00Z" }, Date.parse("2026-12-03T01:00:00Z")), null);
  assert.equal(elapsedSeconds({ status: "running", startedAt: "2026-12-03T00:00:00Z" }, Date.parse("2026-12-03T00:02:05Z")), 125);
  assert.equal(formatElapsed(null), null);
  assert.equal(formatElapsed(42), "0:42");
  assert.equal(formatElapsed(125), "2:05");
  assert.equal(formatElapsed(3665), "1:01:05");

  const start = Date.parse("2026-12-03T00:00:00Z");
  assert.equal(
    pastScraperHardDeadline({ status: "running", startedAt: "2026-12-03T00:00:00Z" }, start + 3599_000),
    false,
  );
  assert.equal(
    pastScraperHardDeadline({ status: "running", startedAt: "2026-12-03T00:00:00Z" }, start + 3601_000),
    true,
  );
  assert.equal(
    pastScraperHardDeadline({ status: "running", startedAt: "2026-12-03T00:00:00Z", hardTimeoutSec: 600 }, start + 601_000),
    true,
  );
});

test("constants match Python backend/competitors/scan_progress.py and runtime_config.py", () => {
  const pyProgress = fs.readFileSync(path.join(BACKEND, "competitors", "scan_progress.py"), "utf8");
  const pyRuntime = fs.readFileSync(path.join(BACKEND, "worker", "runtime_config.py"), "utf8");

  const readConst = (src, name) => {
    const match = src.match(new RegExp(`^${name}\\s*=\\s*(\\d+)`, "m"));
    assert.ok(match, `missing ${name} in Python`);
    return Number(match[1]);
  };

  assert.equal(PROGRESS_SCANNING_CEILING, readConst(pyProgress, "PROGRESS_SCANNING_CEILING"));
  assert.equal(PROGRESS_SAVING_PERCENT, readConst(pyProgress, "PROGRESS_SAVING_PERCENT"));
  assert.equal(PROGRESS_DONE_PERCENT, readConst(pyProgress, "PROGRESS_DONE_PERCENT"));

  const runtimeMatch = pyRuntime.match(/WORKER_SCRAPER_HARD_TIMEOUT_SEC",\s*(\d+)/);
  assert.ok(runtimeMatch, "missing WORKER_SCRAPER_HARD_TIMEOUT_SEC default in runtime_config.py");
  assert.equal(DEFAULT_SCRAPER_HARD_TIMEOUT_SEC, Number(runtimeMatch[1]));
});

test("reused .tr-progress-* classes exist in globals.css", () => {
  const css = fs.readFileSync(path.join(FRONTEND, "src", "app", "globals.css"), "utf8");
  for (const className of REUSED_PROGRESS_CLASSES) {
    assert.match(
      css,
      new RegExp(`\\.${className}\\b`),
      `expected .${className} to be defined in src/app/globals.css`,
    );
  }
});

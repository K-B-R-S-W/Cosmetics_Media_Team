import test from "node:test";
import assert from "node:assert/strict";

import { trendScanBanner } from "../src/lib/trends/scanBanner.js";

/**
 * STEP 4: the banner states, from the live trend_runs row and the wake result.
 * The bare "A scan is already running" sentence must never be the whole story.
 */

const queued = { id: "run-1", status: "queued" };
const running = { id: "run-1", status: "running" };

test("nothing is rendered when no scan is queued or running", () => {
  assert.equal(trendScanBanner({}), null);
  assert.equal(trendScanBanner({ active: null, wake: null }), null);
});

test("a running scan is Running", () => {
  const banner = trendScanBanner({ active: running });
  assert.equal(banner.state, "running");
  assert.equal(banner.tone, "ok");
  assert.doesNotMatch(banner.text, /Nothing is lost/);
});

test("a queued scan with a disabled wake says the worker is not started", () => {
  const banner = trendScanBanner({
    active: queued,
    wake: {
      enabled: false,
      reason: "disabled",
      message: "Automatic start-up is off, so the scan waits for a worker to be started by hand.",
    },
  });
  assert.equal(banner.state, "not_started");
  assert.equal(banner.tone, "warn");
  assert.match(banner.title, /worker not started/i);
  assert.match(banner.text, /Automatic start-up is off/);
  assert.match(banner.text, /Nothing is lost/);
});

test("a queued scan with a failed wake shows the real reason", () => {
  const banner = trendScanBanner({
    active: queued,
    wake: { enabled: true, reason: "failed", message: "Fly API rejected the token (HTTP 401)" },
  });
  assert.equal(banner.state, "not_started");
  assert.match(banner.text, /rejected the token/);
  assert.match(banner.text, /Nothing is lost/);
});

test("an exhausted wake limit shows WAKE_LIMIT_MESSAGE in the banner", () => {
  const banner = trendScanBanner({
    active: queued,
    wake: {
      enabled: true,
      reason: "wake_limit_reached",
      message: "The worker did not start after 3 attempts. Check the Fly machine, then re-queue the work.",
    },
  });
  assert.equal(banner.state, "not_started");
  assert.equal(banner.tone, "warn");
  assert.match(banner.text, /did not start after 3 attempts/);
  assert.match(banner.text, /Nothing is lost/);
});

test("a queued scan with an accepted wake is Starting worker", () => {
  const banner = trendScanBanner({
    active: queued,
    wake: { enabled: true, started: true, reason: "started" },
  });
  assert.equal(banner.state, "starting");
  assert.equal(banner.title, "Starting worker");
  assert.doesNotMatch(banner.text, /Nothing is lost/);

  const already = trendScanBanner({
    active: queued,
    wake: { enabled: true, started: true, already_running: true, reason: "already_running" },
  });
  assert.equal(already.state, "starting");
});

test("a queued scan with no wake result (e.g. after a reload) is Queued", () => {
  const banner = trendScanBanner({ active: queued, wake: null });
  assert.equal(banner.state, "queued");
  assert.match(banner.text, /Waiting for a worker/);
  assert.doesNotMatch(banner.text, /Nothing is lost/);
});

test("running wins over a stale failed wake", () => {
  const banner = trendScanBanner({
    active: running,
    wake: { enabled: true, reason: "failed", message: "timed out" },
  });
  assert.equal(banner.state, "running");
});

for (const [platform, label] of [["tiktok", "TikTok"], ["youtube", "YouTube"], ["instagram", "Instagram"], ["facebook", "Facebook"]]) {
  test(`a running ${platform} scan names ${label}`, () => {
    const banner = trendScanBanner({ active: { ...running, platform } });
    assert.equal(banner.text, `The worker is scanning ${label}. New reels appear as soon as it finishes.`);
  });
}

test("a running scan whose platform is unknown names none", () => {
  const banner = trendScanBanner({ active: running });
  assert.equal(banner.text, "The worker is scanning. New reels appear as soon as it finishes.");
});

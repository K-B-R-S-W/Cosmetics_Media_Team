import test from "node:test";
import assert from "node:assert/strict";

import {
  checkpointOfStore,
  cooldownRemainingSec,
  cooldownSkipMessage,
  formatClock,
  formatCountdown,
  rateLimitOfJob,
  rateLimitsByStore,
  remainingPages,
  resumeLabel,
  splitCoolingStores,
} from "../src/lib/productIntel/rateLimit.js";

const NOW = Date.parse("2026-12-01T10:00:00.000Z");

function job(overrides = {}) {
  return {
    id: "job-1",
    store_id: "s1",
    status: "blocked",
    details: {
      retry_after_sec: 60,
      retry_at: "2026-12-01T10:01:00.000Z",
      rate_limit: {
        host: "libertystore.lk",
        retry_after_sec: 60,
        retry_at: "2026-12-01T10:01:00.000Z",
        request_ordinal: 7,
        host_elapsed_sec: 4.2,
        pages_read: 3,
      },
    },
    ...overrides,
  };
}

test("a blocked job carries the exact retry facts the worker wrote", () => {
  const info = rateLimitOfJob(job());
  assert.equal(info.host, "libertystore.lk");
  assert.equal(info.retry_after_sec, 60);
  assert.equal(info.request_ordinal, 7);
  assert.equal(info.host_elapsed_sec, 4.2);
  assert.equal(info.pages_read, 3);
  assert.equal(info.until_ms, NOW + 60_000);
});

test("a job with no retry time has no cooldown", () => {
  assert.equal(rateLimitOfJob({ details: {} }), null);
  assert.equal(rateLimitOfJob({}), null);
});

test("only a cooldown that has not elapsed is returned per store", () => {
  const jobs = [
    job(),
    job({ id: "old", updated_at: "2026-11-01T00:00:00Z" }),
    job({
      id: "expired",
      store_id: "s2",
      details: { retry_at: "2026-12-01T09:00:00.000Z" },
    }),
  ];
  const limits = rateLimitsByStore(jobs, NOW);
  assert.deepEqual(Object.keys(limits), ["s1"]);
  assert.equal(limits.s1.retry_at, "2026-12-01T10:01:00.000Z");
});

test("the newest job wins when a store has an older blocked job", () => {
  const limits = rateLimitsByStore(
    [
      job({ id: "blocked", updated_at: "2026-11-30T09:00:00Z" }),
      job({
        id: "recovered",
        status: "complete",
        updated_at: "2026-12-01T09:59:00Z",
        details: {},
      }),
    ],
    NOW,
  );
  assert.deepEqual(limits, {});
});

test("Scan all skips only the store still inside its cooldown", () => {
  const stores = [
    { id: "s1", domain: "libertystore.lk", rate_limited_until: "2026-12-01T10:01:00.000Z" },
    { id: "s2", domain: "shop2.lk", rate_limited_until: null },
    { id: "s3", domain: "shop3.lk" },
  ];
  const { ready, skipped } = splitCoolingStores(stores, ["s1", "s2", "s3"], NOW);
  assert.deepEqual(ready, ["s2", "s3"]);
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].domain, "libertystore.lk");
  assert.equal(skipped[0].until, "2026-12-01T10:01:00.000Z");
  assert.match(cooldownSkipMessage(skipped, NOW), /Skipped libertystore\.lk until/);
});

test("an elapsed cooldown is not skipped", () => {
  const stores = [
    { id: "s1", domain: "libertystore.lk", rate_limited_until: "2026-12-01T09:59:00.000Z" },
  ];
  const { ready, skipped } = splitCoolingStores(stores, ["s1"], NOW);
  assert.deepEqual(ready, ["s1"]);
  assert.deepEqual(skipped, []);
  assert.equal(cooldownRemainingSec(stores[0], NOW), 0);
});

test("the countdown and the wall-clock label are deterministic", () => {
  assert.equal(formatCountdown("2026-12-01T10:00:42.000Z", NOW), "0:42");
  assert.equal(formatCountdown("2026-12-01T10:01:05.000Z", NOW), "1:05");
  // Asia/Colombo is the timezone every Product Intel timestamp uses.
  assert.equal(formatClock("2026-12-01T10:11:00.000Z"), "3:41 PM");
});

// ---------------------------------------------------------------- resume ----

function resumableStore(overrides = {}) {
  return {
    id: "s1",
    status: "blocked",
    last_complete: { pages_read: 6 },
    feed_checkpoint: {
      next_page: 4,
      pages_read_total: 3,
      updated_at: "2026-12-01T09:30:00.000Z",
      max_age_hours: 24,
      feed_pass: "plain",
    },
    ...overrides,
  };
}

test("a blocked store with a fresh cursor says where it resumes", () => {
  assert.equal(
    resumeLabel(resumableStore(), NOW),
    "Resumes from page 4 \u00b7 3 pages saved",
  );
  // Singular/plural follows the count, never a fixed word.
  assert.equal(
    resumeLabel(
      resumableStore({ feed_checkpoint: { next_page: 2, pages_read_total: 1, updated_at: "2026-12-01T09:30:00.000Z", max_age_hours: 24 } }),
      NOW,
    ),
    "Resumes from page 2 \u00b7 1 page saved",
  );
});

test("a partial store resumes too, a complete one never does", () => {
  assert.match(resumeLabel(resumableStore({ status: "partial" }), NOW), /Resumes from page 4/);
  assert.equal(resumeLabel(resumableStore({ status: "complete" }), NOW), null);
});

test("a cursor older than max age is not promised", () => {
  const expired = resumableStore({
    feed_checkpoint: {
      next_page: 4,
      pages_read_total: 3,
      updated_at: "2026-11-29T10:00:00.000Z",
      max_age_hours: 24,
    },
  });
  assert.equal(checkpointOfStore(expired, NOW), null);
  assert.equal(resumeLabel(expired, NOW), null);
});

test("a store with no cursor renders no resume line", () => {
  assert.equal(resumeLabel(resumableStore({ feed_checkpoint: null }), NOW), null);
  assert.equal(resumeLabel({ status: "blocked" }, NOW), null);
  // A malformed cursor is ignored, never guessed at.
  assert.equal(resumeLabel(resumableStore({ feed_checkpoint: { next_page: 0 } }), NOW), null);
});

test("the remaining page count excludes the pages already saved", () => {
  // Six pages in the catalogue, resuming at page 4 -> pages 4, 5, 6 remain.
  assert.equal(remainingPages(resumableStore(), NOW), 3);
  // Without a known catalogue size there is no honest estimate to give.
  assert.equal(remainingPages(resumableStore({ last_complete: null }), NOW), null);
});

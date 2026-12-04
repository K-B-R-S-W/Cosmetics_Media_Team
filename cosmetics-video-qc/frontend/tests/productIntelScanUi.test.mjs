import test from "node:test";
import assert from "node:assert/strict";

import {
  countLabel,
  phaseText,
  progressViewModel,
  scanResultBanner,
} from "../src/lib/productIntel/scanUi.js";

const NOW = Date.parse("2026-12-01T10:00:00.000Z");
const COMPLETE = { status: "complete", scope: "full_catalogue", records_read: 4072, pages_read: 16 };
const BLOCKED = {
  status: "blocked",
  scope: "full_catalogue",
  error_class: "http_429",
  records_read: 796,
  errors: [{ class: "http_429", message: "blocked with HTTP 429 after 2 retries (waited 40s)" }],
};

test("a complete store shows its real product count", () => {
  assert.equal(countLabel({ latest: COMPLETE, lastComplete: COMPLETE }), "4,072 products");
});

test("a blocked store says how much of the last complete catalogue it read", () => {
  assert.equal(
    countLabel({ latest: BLOCKED, lastComplete: COMPLETE }),
    "796 of about 4,072 read",
  );
});

test("a blocked store that read nothing still names the expected total", () => {
  assert.equal(
    countLabel({ latest: { ...BLOCKED, records_read: 0 }, lastComplete: COMPLETE }),
    "0 of about 4,072 read",
  );
  assert.notEqual(
    countLabel({ latest: { ...BLOCKED, records_read: 0 }, lastComplete: COMPLETE }),
    "0 products",
  );
});

test("with no scan at all the last complete count is still shown, never zero", () => {
  assert.equal(countLabel({ latest: null, lastComplete: COMPLETE }), "4,072 products");
  assert.equal(countLabel({ latest: null, lastComplete: null }), "no products yet");
});

test("the phase line names the page and the last complete page count", () => {
  assert.equal(
    phaseText("reading_catalogue", { pages_read: 3, pages_expected: 16 }, NOW),
    "Reading catalogue · page 4 of about 16",
  );
  assert.equal(phaseText("reading_catalogue", { pages_read: 3 }, NOW), "Reading catalogue · page 4");
});

test("the waiting phase counts down to the resume time", () => {
  assert.equal(
    phaseText(
      "waiting_rate_limit",
      { waiting_until: "2026-12-01T10:00:42.000Z" },
      NOW,
    ),
    "Waiting out a rate limit · resuming in 0:42",
  );
});

test("progress is determinate with an expected page count and indeterminate without one", () => {
  const determinate = progressViewModel(
    {
      scan: { started_at: "2026-12-01T09:59:00.000Z" },
      stores: [
        {
          status: "running",
          domain: "libertystore.lk",
          progress: { phase: "reading_catalogue", pages_read: 3, pages_expected: 16 },
        },
      ],
    },
    NOW,
  );
  assert.equal(determinate.determinate, true);
  assert.equal(determinate.percent, 19);
  assert.equal(determinate.elapsedSec, 60);
  assert.equal(determinate.text, "Reading catalogue · page 4 of about 16");

  const indeterminate = progressViewModel(
    {
      stores: [
        {
          status: "running",
          domain: "shop.lk",
          progress: { phase: "reading_catalogue", pages_read: 2 },
        },
      ],
    },
    NOW,
  );
  assert.equal(indeterminate.determinate, false);
  assert.equal(indeterminate.percent, 0);
});

test("a cooldown makes the card the Waiting state and the chip Rate limited", () => {
  const model = progressViewModel(
    {
      stores: [
        {
          status: "running",
          domain: "libertystore.lk",
          rate_limited_until: "2026-12-01T10:00:42.000Z",
          progress: { phase: "waiting_rate_limit", pages_read: 3, pages_expected: 16 },
        },
      ],
    },
    NOW,
  );
  assert.equal(model.isWaiting, true);
  assert.equal(model.text, "Waiting out a rate limit · resuming in 0:42");
  assert.equal(model.chips[0].tone, "rate");
  assert.equal(model.chips[0].label, "Rate limited");
});

test("a single rate-limited store gets its own named result banner", () => {
  const banner = scanResultBanner(
    { status: "failed" },
    [
      {
        ...BLOCKED,
        domain: "libertystore.lk",
        store_id: "s1",
        rate_limited_until: "2026-12-01T10:01:00.000Z",
        rate_limit: { host: "libertystore.lk", retry_after_sec: 60 },
        progress: { records_expected: 4072 },
      },
    ],
    NOW,
  );
  assert.equal(banner.tone, "rate");
  assert.equal(banner.title, "libertystore.lk is rate limiting us");
  assert.match(banner.detail, /Read 796 of about 4,072 products/);
  assert.match(banner.detail, /wait 60 seconds/);
  assert.equal(banner.retryAt, "2026-12-01T10:01:00.000Z");
  // 10:01 UTC is 3:31 PM in Asia/Colombo.
  assert.equal(banner.retryLabel, "Retry at 3:31 PM");
});

test("the failure title is grammatical for one store and for a subset", () => {
  const one = scanResultBanner({}, [{ domain: "a.lk", status: "failed" }], NOW);
  assert.equal(one.title, "1 store couldn't be scanned");
  const subset = scanResultBanner(
    {},
    [
      { domain: "a.lk", status: "complete" },
      { domain: "b.lk", status: "complete" },
      { domain: "c.lk", status: "failed" },
      { domain: "d.lk", status: "blocked" },
      { domain: "e.lk", status: "blocked" },
    ],
    NOW,
  );
  assert.equal(subset.title, "3 of 5 stores couldn't be scanned");
});

test("a clean scan and a partial scan have their own variants", () => {
  const success = scanResultBanner({}, [{ domain: "a.lk", status: "complete" }], NOW);
  assert.equal(success.tone, "success");
  assert.equal(success.title, "The store was scanned");
  const partial = scanResultBanner(
    {},
    [
      { domain: "a.lk", status: "complete" },
      { domain: "b.lk", status: "partial" },
    ],
    NOW,
  );
  assert.equal(partial.tone, "partial");
  assert.equal(partial.title, "The scan finished with gaps");
});

test("a stopped scan shows Stopped and never raises the failure banner", () => {
  const stopped = scanResultBanner(
    { status: "stopped", stop_requested_at: "2026-12-01T09:59:00.000Z" },
    [
      { domain: "a.lk", status: "complete" },
      { domain: "b.lk", status: "partial", error_class: "stopped" },
    ],
    NOW,
  );
  assert.equal(stopped.tone, "partial");
  assert.equal(stopped.title, "Scan stopped");
  assert.doesNotMatch(stopped.title, /couldn't be scanned/i);

  const stoppedOnly = scanResultBanner(
    { status: "stopped", stop_requested_at: "2026-12-01T09:59:00.000Z" },
    [{ domain: "b.lk", status: "partial", error_class: "stopped" }],
    NOW,
  );
  assert.equal(stoppedOnly.tone, "partial");
  assert.equal(stoppedOnly.title, "Scan stopped");
  assert.equal(stoppedOnly.detail, "Stopped by user. Products already read are kept.");
});

test("progressViewModel shows Stopping while stop_requested_at is set", () => {
  const live = progressViewModel(
    {
      scan: { status: "running", stop_requested_at: "2026-12-01T09:59:30.000Z" },
      stores: [{ status: "running", domain: "libertystore.lk" }],
      worker: { heartbeat_fresh: true },
    },
    NOW,
  );
  assert.equal(live.stopping, true);
  assert.equal(live.phase, "stopping");
  assert.equal(live.text, "Finishing the current store. Products already read are kept.");
  assert.equal(live.chips[0].label, "Stopping…");

  const offline = progressViewModel(
    {
      scan: { status: "running", stop_requested_at: "2026-12-01T09:59:30.000Z" },
      stores: [{ status: "running", domain: "libertystore.lk" }],
      worker: { heartbeat_fresh: false },
    },
    NOW,
  );
  assert.equal(offline.stopping, true);
  assert.equal(offline.workerOffline, true);
  assert.equal(
    offline.text,
    "Worker is offline. The scan will close when it is back or after the heartbeat expires.",
  );
});

/**
 * The status badge's state machine, rendered against real API payload shapes.
 *
 * The badge only paints what the health contract can prove:
 *   * no heartbeat AND no work evidence -> neutral Standby (a never-run or
 *     unreadable-queue deployment is not an outage);
 *   * a queue counter, queuedAgeSec or oldestQueuedAt -> red;
 *   * a non-on-demand worker answering 503 error -> red, except the badge's own
 *     failed fetch and the frame before the first answer.
 *
 * The counter list is the one normalizeQueue returns in src/lib/healthContract.js
 * (plus queuedAgeSec, added by attachOnDemand). Each counter is tested ALONE, so
 * a key that stops being sent or stops being read fails here.
 */
import test, { after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";

import {
  setupDom,
  clearConsoleErrors,
  installFetchMock,
} from "./support/dom.mjs";

setupDom();
const { render, screen, cleanup, waitFor } = await import("@testing-library/react");
const SystemStatusBadge = (await import("../src/app/components/SystemStatusBadge.jsx")).default;

const COUNTERS = [
  "analysisQueued",
  "analysisRunning",
  "scraperQueued",
  "scraperRunning",
  "checkQueued",
  "checkRunning",
  "productIntelQueued",
  "productIntelRunning",
  "queuedTotal",
  "runningTotal",
  "queuedAgeSec",
];
const VALID_DATE = "2026-12-02T00:00:00.000Z";

beforeEach(() => {
  cleanup();
  clearConsoleErrors();
});
after(() => cleanup());

function payload(overrides = {}) {
  return {
    version: 1,
    status: "error",
    reason: "heartbeat_absent",
    worker: "offline",
    deployPaused: false,
    heartbeatFreshness: "absent",
    onDemandWorker: true,
    displayState: "problem",
    queue: {},
    ...overrides,
  };
}

function renderWith(body, status = 503) {
  installFetchMock([[/\/api\/health\/detail/, { status, json: body }]]);
  const view = render(createElement(SystemStatusBadge));
  return { ...view, badge: screen.getByTestId("system-status-badge") };
}

async function expectStatus(badge, expected) {
  await waitFor(() => assert.equal(badge.getAttribute("data-status"), expected));
}

for (const key of COUNTERS) {
  test(`${key} alone keeps a no-heartbeat on-demand worker red`, async () => {
    const { badge } = renderWith(payload({ queue: { [key]: 1 } }));
    await expectStatus(badge, "problem");
  });
}

test("oldestQueuedAt alone (valid date) keeps the worker red", async () => {
  const { badge } = renderWith(payload({ queue: { oldestQueuedAt: VALID_DATE } }));
  await expectStatus(badge, "problem");
});

test("all counters zero and no oldest time is neutral Standby", async () => {
  const queue = Object.fromEntries(COUNTERS.map((key) => [key, 0]));
  queue.oldestQueuedAt = null;
  const { badge } = renderWith(payload({ queue }));
  await expectStatus(badge, "standby");
});

test('a "0" string is not evidence of work', async () => {
  const queue = Object.fromEntries(COUNTERS.map((key) => [key, "0"]));
  queue.oldestQueuedAt = "";
  const { badge } = renderWith(payload({ queue }));
  await expectStatus(badge, "standby");
});

test("an invalid oldestQueuedAt is not evidence of work", async () => {
  const { badge } = renderWith(payload({ queue: { oldestQueuedAt: "not-a-date" } }));
  await expectStatus(badge, "standby");
});

test("a missing queue block is neutral Standby, not red", async () => {
  const { badge } = renderWith(payload({ queue: null }));
  await expectStatus(badge, "standby");
});

test("the server's never-run payload is neutral Standby", async () => {
  const queue = Object.fromEntries(COUNTERS.map((key) => [key, 0]));
  queue.oldestQueuedAt = null;
  const { badge } = renderWith(payload({ displayState: "standby", queue }));
  await expectStatus(badge, "standby");
  await waitFor(() => assert.match(badge.textContent, /STANDBY/));
});

test("a queue older than 90 s stays SYSTEM OFFLINE", async () => {
  const { badge } = renderWith(payload({
    queue: { analysisQueued: 1, queuedAgeSec: 120, oldestQueuedAt: VALID_DATE },
  }));
  await expectStatus(badge, "problem");
  await waitFor(() => assert.match(badge.textContent, /SYSTEM OFFLINE/));
});

test("a stalled poll loop on an always-on worker stays SYSTEM OFFLINE", async () => {
  const { badge } = renderWith(payload({
    onDemandWorker: false,
    status: "error",
    reason: "poll_loop_stalled",
    worker: "offline",
    heartbeatFreshness: "fresh",
    displayState: null,
    queue: null,
  }));
  await expectStatus(badge, "problem");
  await waitFor(() => assert.match(badge.textContent, /poll_loop_stalled/));
});

test("the badge's own failed fetch stays neutral", async () => {
  globalThis.fetch = async () => {
    throw new Error("network down");
  };
  const view = render(createElement(SystemStatusBadge));
  const badge = screen.getByTestId("system-status-badge");
  await expectStatus(badge, "standby");
  assert.equal(badge.getAttribute("data-status"), "standby");
  view.unmount();
});

test("the frame before the first health answer is neutral, not red", async () => {
  let resolveFetch;
  globalThis.fetch = () => new Promise((resolve) => {
    resolveFetch = resolve;
  });
  const view = render(createElement(SystemStatusBadge));
  const badge = screen.getByTestId("system-status-badge");

  // Nothing has been asked yet: the placeholder must not read as an outage.
  assert.equal(badge.getAttribute("data-status"), "standby");

  resolveFetch({
    ok: false,
    status: 503,
    json: async () => payload({ queue: { analysisQueued: 1, queuedAgeSec: 120 } }),
  });
  await expectStatus(badge, "problem");
  view.unmount();
});

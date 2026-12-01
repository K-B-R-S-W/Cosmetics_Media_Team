import test from "node:test";
import assert from "node:assert/strict";

import { headerState, scanIsLive } from "../src/lib/productIntel/liveScan.js";

/**
 * THE DEFECT
 *
 *   After a scan finished, the Product Intel header pill kept saying "Scanning"
 *   until the page was reloaded. `page.jsx` rendered
 *
 *       state={background || scanId ? "scanning" : ...}
 *
 *   and the terminal branch of the poll effect stores the FINISHED scan in
 *   `background` so the summary notice can render. Nothing ever cleared that
 *   value, so a finished scan went on voting "scanning" forever.
 *
 * THE CONTRACT
 *
 *   `headerState` is the pill, derived from real rows only. A scan is in progress
 *   exactly when a tracking id is held AND that scan's own status is still queued
 *   or running. `background` does not exist in this signature, which is the
 *   structural reason the bug cannot come back: there is no finished-scan flag
 *   for it to read.
 */

const live = (status, extra = {}) => ({ id: "scan-1", status, ...extra });

test("a queued or running scan with a tracking id is 'scanning'", () => {
  for (const status of ["queued", "running"]) {
    assert.equal(
      headerState({ scan: live(status), trackedId: "scan-1", attention: 0 }),
      "scanning",
      status,
    );
  }
});

test("a FINISHED scan is never 'scanning', whatever tracking id is left over", () => {
  // The regression: the terminal branch used to leave `background` set, and the
  // pill read it. Every terminal status must fall through.
  for (const status of ["complete", "partial", "failed", "stopped", "blocked", "not_checked"]) {
    assert.equal(
      headerState({ scan: live(status), trackedId: "scan-1", attention: 0 }),
      "idle",
      `${status} must not read as scanning`,
    );
  }
});

test("after a terminal poll the page holds no tracking id, so the pill is Idle", () => {
  // What the poll effect actually produces on terminal: scanId cleared, liveScan
  // nulled, `background` holding the finished scan (which is NOT an input here).
  assert.equal(
    headerState({ scan: null, trackedId: null, attention: 0 }),
    "idle",
  );
});

test("a live scan row with no tracking id is not scanning", () => {
  // A row can be stale in a cached payload; without an id we are not polling it.
  assert.equal(headerState({ scan: live("running"), trackedId: null, attention: 0 }), "idle");
  assert.equal(headerState({ scan: live("running"), trackedId: "", attention: 0 }), "idle");
});

test("stores needing attention show 'attention' once nothing is live", () => {
  assert.equal(headerState({ scan: null, trackedId: null, attention: 2 }), "attention");
  // And a live scan outranks it: the pill reports the scan in progress.
  assert.equal(
    headerState({ scan: live("running"), trackedId: "scan-1", attention: 2 }),
    "scanning",
  );
});

test("an unknown attention count is not a real zero, so it reads Idle", () => {
  // `storeSummary.attention` starts as null and stays null when the store list
  // fails to load. An unknown must not be rendered as "Needs attention".
  assert.equal(headerState({ scan: null, trackedId: null, attention: null }), "idle");
  assert.equal(headerState({ scan: null, trackedId: null, attention: undefined }), "idle");
  assert.equal(headerState({ scan: null, trackedId: null }), "idle");
});

test("scanIsLive agrees with the statuses the badge uses", () => {
  assert.equal(scanIsLive(live("queued")), true);
  assert.equal(scanIsLive(live("running")), true);
  assert.equal(scanIsLive(live("complete")), false);
  assert.equal(scanIsLive(null), false);
});

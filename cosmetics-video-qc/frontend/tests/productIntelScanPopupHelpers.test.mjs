import test from "node:test";
import assert from "node:assert/strict";

import { footerStateFor } from "../src/app/product-intel/scanPopupHelpers.js";

test("footerStateFor returns running state with Stop scan as the primary action", () => {
  const running = footerStateFor({ running: true, stopRequested: false });
  assert.equal(running.mode, "running");
  assert.equal(running.reason, "A scan is running");
  assert.equal(running.stopLabel, "Stop scan");
  assert.equal(running.stopDisabled, false);

  const stopping = footerStateFor({ running: true, stopRequested: true });
  assert.equal(stopping.mode, "running");
  assert.equal(stopping.stopLabel, "Stopping…");
  assert.equal(stopping.stopDisabled, true);
});

test("footerStateFor returns idle state with counts and disabled reasons", () => {
  const empty = footerStateFor({ running: false, selectedCount: 0, competitorCount: 5, failedCount: 2 });
  assert.equal(empty.mode, "idle");
  assert.equal(empty.clearDisabled, true);
  assert.equal(empty.scanSelectedDisabled, true);
  assert.equal(empty.scanAllDisabled, false);
  assert.equal(empty.rescanFailedLabel, "Rescan failed or partial (2)");

  const selected = footerStateFor({ running: false, selectedCount: 3, competitorCount: 5, failedCount: 0 });
  assert.equal(selected.clearDisabled, false);
  assert.equal(selected.scanSelectedDisabled, false);
  assert.equal(selected.rescanFailedDisabled, true);
});

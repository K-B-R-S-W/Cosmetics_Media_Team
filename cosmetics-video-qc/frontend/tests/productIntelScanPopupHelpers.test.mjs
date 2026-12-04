import test from "node:test";
import assert from "node:assert/strict";

import { brightDataSummary, footerStateFor } from "../src/app/product-intel/scanPopupHelpers.js";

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

test("brightDataSummary formats a concise single line without credits-left noise", () => {
  assert.equal(
    brightDataSummary({
      pages_by_method: { direct: 2, brightdata_fallback: 14 },
      credits_reserved: 14,
      budget_remaining: 4462,
      monthly_ceiling: 4500,
    }),
    "14 of 16 pages via fallback · 14 credits used",
  );
  assert.equal(
    brightDataSummary({
      pages_by_method: { direct: 0, brightdata_fallback: 5 },
      credits_reserved: 5,
    }),
    "5 pages via fallback · 5 credits used",
  );
  assert.equal(brightDataSummary({ pages_by_method: { direct: 3, brightdata_fallback: 0 } }), "");
});

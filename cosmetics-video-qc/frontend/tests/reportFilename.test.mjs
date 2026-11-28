import test from "node:test";
import assert from "node:assert/strict";

import {
  displayReportFilename,
  stripUuidPrefix,
} from "../src/lib/reportFilename.js";

/**
 * CHECKPOINT 13 D15.2: the Dashboard's "Recent Video Quality Reports" card showed
 * "4914958e-5617-4c7a-...-f291fc7294e9_New Meta.mp4". The upload's UUID prefix is a
 * storage detail and must never reach the reader. The stored value is not changed.
 */

const UUID = "4914958e-5617-4c7a-9c0e-2f2b7c8f2914";

test("a leading UUID prefix and its underscore are removed", () => {
  assert.equal(stripUuidPrefix(`${UUID}_New Meta.mp4`), "New Meta.mp4");
});

test("the prefix match is case-insensitive", () => {
  assert.equal(stripUuidPrefix(`${UUID.toUpperCase()}_New Meta.mp4`), "New Meta.mp4");
  assert.equal(stripUuidPrefix("4914958E-5617-4c7a-9C0E-2f2b7c8f2914_Clip.mp4"), "Clip.mp4");
});

test("nested underscores in the name survive", () => {
  assert.equal(
    stripUuidPrefix(`${UUID}_report_final_v2.mp4`),
    "report_final_v2.mp4",
  );
});

test("a name with no prefix is unchanged", () => {
  assert.equal(stripUuidPrefix("New Meta.mp4"), "New Meta.mp4");
  assert.equal(stripUuidPrefix("report_final_v2.mp4"), "report_final_v2.mp4");
});

test("only ONE leading prefix is removed", () => {
  assert.equal(
    stripUuidPrefix(`${UUID}_${UUID}_Clip.mp4`),
    `${UUID}_Clip.mp4`,
  );
});

test("a non-UUID lookalike is left alone", () => {
  // Too short, not hex, wrong separator — none of these are the storage prefix.
  assert.equal(stripUuidPrefix("1234_Clip.mp4"), "1234_Clip.mp4");
  assert.equal(stripUuidPrefix("zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz_Clip.mp4"), "zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz_Clip.mp4");
  assert.equal(stripUuidPrefix(`${UUID}-Clip.mp4`), `${UUID}-Clip.mp4`);
  assert.equal(stripUuidPrefix(`clip_${UUID}_Clip.mp4`), `clip_${UUID}_Clip.mp4`);
});

test("a UUID that is not a prefix is not removed", () => {
  assert.equal(stripUuidPrefix(`Clip ${UUID}.mp4`), `Clip ${UUID}.mp4`);
});

test("empty and missing values do not throw", () => {
  assert.equal(stripUuidPrefix(""), "");
  assert.equal(stripUuidPrefix(null), "");
  assert.equal(stripUuidPrefix(undefined), "");
});

test("the Dashboard display helper keeps the prefix off and never returns blank", () => {
  assert.equal(displayReportFilename(`${UUID}_New Meta.mp4`), "New Meta.mp4");
  assert.equal(displayReportFilename("New Meta.mp4"), "New Meta.mp4");
  // A name that is ONLY a prefix must not render as an empty line.
  assert.equal(displayReportFilename(`${UUID}_`), "Unknown video");
  assert.equal(displayReportFilename(""), "Unknown video");
  assert.equal(displayReportFilename(null), "Unknown video");
});

test("historyList re-exports the ONE implementation so no copy can drift", async () => {
  const history = await import("../src/lib/historyList.js");
  assert.equal(
    history.stripUuidPrefix,
    stripUuidPrefix,
    "historyList.stripUuidPrefix must be the same function object, not a re-implementation",
  );
  assert.equal(history.mapHistoryRow({ filename: `${UUID}_Clip.mp4` }).filename, "Clip.mp4");
});

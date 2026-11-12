import test from "node:test";
import assert from "node:assert/strict";

import { formatOrdinalText, parseSummaryRows } from "../src/lib/summaryText.js";

test("labelled markdown becomes separate rows", () => {
  const rows = parseSummaryRows(
    "**Strong opening:** The product reveal lands early. - **Audience fit:** Skincare buyers. - **Timing:** The 87.2th percentile is Wednesday evening.",
  );
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((row) => row.label), ["Strong opening", "Audience fit", "Timing"]);
  assert.match(rows[0].text, /product reveal/);
  assert.match(rows[2].text, /87th percentile/);
  assert.doesNotMatch(JSON.stringify(rows), /\*\*/);
});

test("a plain summary stays one plain row", () => {
  const rows = parseSummaryRows("The forecast is based on recent posts.");
  assert.deepEqual(rows, [{ label: null, text: "The forecast is based on recent posts." }]);
});

test("dash separators without labels become row breaks", () => {
  const rows = parseSummaryRows("First point - Second point - Third point");
  assert.deepEqual(rows, [
    { label: null, text: "First point" },
    { label: null, text: "Second point" },
    { label: null, text: "Third point" },
  ]);
});

test("ordinals are formatted from decimals and corrected", () => {
  assert.equal(formatOrdinalText("87.2th percentile"), "87th percentile");
  assert.equal(formatOrdinalText("1st, 2nd, 3rd, 11th, 21st, 22th"), "1st, 2nd, 3rd, 11th, 21st, 22nd");
});

test("empty or missing text has no rows", () => {
  assert.deepEqual(parseSummaryRows(""), []);
  assert.deepEqual(parseSummaryRows(null), []);
});

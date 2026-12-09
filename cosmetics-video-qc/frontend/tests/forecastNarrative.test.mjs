import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { formatSriLanka, proposedSlot, renderNarrativeMarkdown } from "../src/lib/forecastNarrative.js";

// RUN 4 / Step 6. Three bugs:
// * raw "###" showed because the narrative was rendered as plain text;
// * the narrative invented numbers and a slot that disagreed with the panel;
// * the proposed slot defaulted to the analysis time.

const HERE = path.dirname(fileURLToPath(import.meta.url));

test("markdown is rendered, not escaped text", () => {
  const html = renderNarrativeMarkdown("### Summary\nExpected **1,437** views.");
  assert.match(html, /<h4>Summary<\/h4>/);
  assert.match(html, /<strong>1,437<\/strong>/);
  assert.doesNotMatch(html, /###/);
});

test("bullets become a list", () => {
  const html = renderNarrativeMarkdown("- one\n- two");
  assert.match(html, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
});

test("a narrative cannot inject markup", () => {
  const html = renderNarrativeMarkdown('<img src=x onerror="alert(1)"> **bold**');
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
  assert.match(html, /<strong>bold<\/strong>/);
});

test("an empty narrative renders nothing", () => {
  assert.equal(renderNarrativeMarkdown(""), "");
  assert.equal(renderNarrativeMarkdown(null), "");
});

test("Sri Lanka time is UTC+05:30", () => {
  // 2026-11-22T04:00:00Z is 09:30 in Colombo.
  assert.equal(
    formatSriLanka("2026-11-22T04:00:00Z"),
    "Sun 22 Nov, 09:30 (Sri Lanka time)",
  );
});

test("an unparseable time is null, never the analysis time", () => {
  assert.equal(formatSriLanka(null), null);
  assert.equal(formatSriLanka("not-a-date"), null);
});

test("a measured window is shown", () => {
  const slot = proposedSlot({
    timingFit: {
      bucket: "Thursday 18:00-19:00",
      sample_size: 7,
      avg_engagement_rate_in_bucket: 0.042,
      note: "Timing fit: 78th percentile based on 7 historical posts in this window.",
    },
  });
  assert.equal(slot.available, true);
  assert.equal(slot.label, "Thu 23:30–00:30 (Sri Lanka time)");
  assert.equal(slot.sampleSize, 7);
});

test("a timing bucket below MIN_TIMING_SAMPLE (5) is rejected", () => {
  const slot = proposedSlot({
    timingFit: {
      bucket: "Thursday 18:00-19:00",
      sample_size: 4,
      avg_engagement_rate_in_bucket: 0.05,
    },
  });
  assert.equal(slot.available, false);
});

test("no measured window means no slot, not the analysis time", () => {
  const slot = proposedSlot({
    timingFit: { bucket: "Sunday 04:00-05:00", sample_size: 0, avg_engagement_rate_in_bucket: null },
  });
  assert.equal(slot.available, false);
  assert.match(slot.label, /Not enough post history/);
});

test("a missing timing fit never defaults to now", () => {
  for (const prediction of [null, {}, { timingFit: null }]) {
    const slot = proposedSlot(prediction);
    assert.equal(slot.available, false);
  }
});

test("the analysis timestamp is never used as the slot", () => {
  const page = fs.readFileSync(path.join(HERE, "..", "src", "app", "analyzer", "page.jsx"), "utf8");
  const slotBlock = page.slice(page.indexOf('data-testid="forecast-slot"'));
  const region = slotBlock.slice(0, 600);
  assert.doesNotMatch(region, /new Date\(\)/, "the slot must not fall back to now");
  assert.doesNotMatch(region, /createdAt/);
});

test("the narrative is rendered through the markdown helper", () => {
  const page = fs.readFileSync(path.join(HERE, "..", "src", "app", "analyzer", "page.jsx"), "utf8");
  assert.match(page, /renderNarrativeMarkdown\((activePrediction|reportData\.prediction)\.narrative\)/);
  assert.match(page, /data-testid="forecast-narrative"/);
});

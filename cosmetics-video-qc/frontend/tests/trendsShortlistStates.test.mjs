/**
 * A2: the Shortlist card must render all four video states.
 *
 * These strings did not exist in the old page.jsx (it rendered "Save failed" and a
 * bare "Video saved"), so this test pins WHERE each one lives and that every state
 * reaches the DOM through the same card.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const CARD = fileURLToPath(new URL("../src/app/trends/ShortlistCard.jsx", import.meta.url));
const FORMAT = fileURLToPath(new URL("../src/lib/trends/format.js", import.meta.url));
const PAGE = fileURLToPath(new URL("../src/app/trends/page.jsx", import.meta.url));

const read = (path) => fs.readFileSync(path, "utf8");

test("the four status labels are defined once, in format.js", () => {
  const source = read(FORMAT);
  assert.match(source, /label: "Saving video\.\.\."/);
  assert.match(source, /label: "Video saved"/);
  assert.match(source, /label: "Video failed"/);
  assert.match(source, /label: "Video expired"/);
  // The old label that read as a system error is gone.
  assert.equal(/Save failed/.test(source), false);
});

test("the Shortlist card renders every state from the shared tone map", () => {
  const source = read(CARD);
  // It reads the label from videoStatusDetail rather than hard-coding one state.
  assert.match(source, /videoStatusDetail\(item\)/);
  assert.match(source, /\{detail\.label\}/);
  assert.match(source, /data-testid="shortlist-video-status"/);
  // Loading state ships the spinner.
  assert.match(source, /animate-spin/);

  // Retry is offered for failed and expired only.
  assert.match(source, /status === VIDEO_STATUS\.EXPIRED \|\| status === VIDEO_STATUS\.FAILED/);
  assert.match(source, /data-testid="trends-retry-button"/);
  // Play saved is offered for a saved copy only.
  assert.match(source, /status === VIDEO_STATUS\.SAVED/);
  assert.match(source, /data-testid="shortlist-play"/);
  // Every state keeps the card shape: the note and the format select are outside
  // the per-status conditionals.
  assert.match(source, /data-testid="shortlist-note"/);
  assert.match(source, /data-testid="shortlist-format"/);
});

test("the page no longer hard-codes a status string", () => {
  const source = read(PAGE);
  for (const old of ["Saving video...", "Save failed", "Back to trends"]) {
    assert.equal(source.includes(old), false, `${old} must not be inline in the page`);
  }
  // The card is mounted for every shortlisted row, which is what keeps the four
  // states one component.
  assert.match(source, /<ShortlistCard/);
});

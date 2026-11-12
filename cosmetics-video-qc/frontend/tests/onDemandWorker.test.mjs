import test from "node:test";
import assert from "node:assert/strict";

import {
  STARTING_NOTE_DELAY_MS,
  STARTING_NOTE_TEXT,
  onDemandWorkerEnabled,
  shouldShowStartingNote,
} from "../src/lib/onDemandWorker.js";

const SINCE = "2026-11-12T03:00:00.000Z";
const START = new Date(SINCE).getTime();

test("the flag is on only for the exact on value", () => {
  assert.equal(onDemandWorkerEnabled("on"), true);
  assert.equal(onDemandWorkerEnabled(" ON "), true);
  assert.equal(onDemandWorkerEnabled("off"), false);
  assert.equal(onDemandWorkerEnabled(undefined), false);
  assert.equal(onDemandWorkerEnabled(""), false);
});

test("the note waits for the full 10 seconds", () => {
  assert.equal(STARTING_NOTE_DELAY_MS, 10_000);
  assert.equal(
    shouldShowStartingNote({ enabled: true, queued: true, since: SINCE, now: START + 9_000 }),
    false,
  );
  assert.equal(
    shouldShowStartingNote({ enabled: true, queued: true, since: SINCE, now: START + 10_001 }),
    true,
  );
});

test("the note never shows when the flag is off or the job moved on", () => {
  assert.equal(
    shouldShowStartingNote({ enabled: false, queued: true, since: SINCE, now: START + 20_000 }),
    false,
  );
  assert.equal(
    shouldShowStartingNote({ enabled: true, queued: false, since: SINCE, now: START + 20_000 }),
    false,
  );
  assert.equal(
    shouldShowStartingNote({ enabled: true, queued: true, since: null, now: START + 20_000 }),
    false,
  );
});

test("the note text is the exact neutral wording", () => {
  assert.equal(STARTING_NOTE_TEXT, "Starting the analyzer… this can take up to a minute.");
});

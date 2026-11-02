import test from "node:test";
import assert from "node:assert/strict";

import {
  formatSec,
  formatFindingTimestamp,
  mapAudioLoudness,
  extractReportWarnings,
  mapFindingRow,
  mapVideoEvent,
  mapVideoEvents,
} from "../src/lib/reportMapping.js";

test("formatSec returns null for null, undefined, or NaN", () => {
  assert.equal(formatSec(null), null);
  assert.equal(formatSec(undefined), null);
  assert.equal(formatSec(NaN), null);
  assert.equal(formatSec(0), "00:00");
  assert.equal(formatSec(75), "01:15");
});

test("formatFindingTimestamp never falls back to 00:00 - 00:03", () => {
  assert.equal(formatFindingTimestamp(null, null), null);
  assert.equal(formatFindingTimestamp(undefined, undefined), null);
  assert.equal(formatFindingTimestamp(2.8, 4.2), "00:02 - 00:04");
  assert.equal(formatFindingTimestamp(5.0, 5.0), "00:05");
});

test("mapAudioLoudness returns lufs_integrated or null, never -14.2 or voice_rms", () => {
  // Missing or legacy audio object
  assert.equal(mapAudioLoudness(null), null);
  assert.equal(mapAudioLoudness({}), null);
  assert.equal(mapAudioLoudness({ voice_rms_dbfs: -13.5 }), null);

  // When the EBU R128 measurement is present
  assert.equal(mapAudioLoudness({ lufs_integrated: -10.5 }), -10.5);
});

test("extractReportWarnings extracts warnings array cleanly", () => {
  assert.deepEqual(extractReportWarnings(null), []);
  assert.deepEqual(extractReportWarnings({}), []);
  assert.deepEqual(extractReportWarnings({ artifacts: {} }), []);

  const sampleWarnings = [
    { agent: "brand", stage: "qc_judge", warning_type: "agent_failure", message: "Brand check failed" },
  ];
  assert.deepEqual(
    extractReportWarnings({ artifacts: { warnings: sampleWarnings } }),
    sampleWarnings
  );
});

test("mapVideoEvents maps the whole-video event timeline", () => {
  const events = [
    {
      start_s: 0.5,
      end_s: 0.7,
      event_type: "zoom_in",
      category: "CAMERA_MOTION",
      description: "Fast zoom-in",
      confidence: 0.9,
    },
    { start_s: 5.8, end_s: 6.2, type: "flash", category: "editorial_transition", description: "White flash" },
  ];
  const mapped = mapVideoEvents(events);
  assert.equal(mapped.length, 2);
  assert.equal(mapped[0].timestamp, "00:00");
  assert.equal(mapped[0].type, "zoom in");
  assert.equal(mapped[0].category, "camera_motion");
  assert.equal(mapped[1].type, "flash");
  assert.equal(mapped[1].category, "editorial_transition");
  assert.deepEqual(mapVideoEvents(null), []);
  assert.deepEqual(mapVideoEvents("nope"), []);
});

test("mapVideoEvent never invents a timestamp", () => {
  const mapped = mapVideoEvent({ type: "pan", description: "no timing" }, 0);
  assert.equal(mapped.timestamp, null);
});

test("mapFindingRow handles null timestamps honestly without fabricating", () => {
  const rowWithNullTs = {
    id: "f-1",
    title: "Brand absence",
    severity: "RECOMMENDED",
    category: "brand",
    timestamp_start: null,
    timestamp_end: null,
    description: "No logo present.",
  };
  const mapped = mapFindingRow(rowWithNullTs, 0);
  assert.equal(mapped.timestamp, null);
  assert.notEqual(mapped.timestamp, "00:00 - 00:03");

  const rowWithValidTs = {
    id: "f-2",
    title: "Face obscured",
    severity: "RECOMMENDED",
    category: "visual",
    timestamp_start: 3.0,
    timestamp_end: 5.0,
    description: "Packaging in front of face.",
  };
  const mapped2 = mapFindingRow(rowWithValidTs, 1);
  assert.equal(mapped2.timestamp, "00:03 - 00:05");
});

test("mapFindingRow shows 'unknown' when the backend could not ground the evidence", () => {
  // P3.3 B1 (A1/A2): timestamp outside the video, or an absence finding with no frame.
  const outOfRange = mapFindingRow({
    id: "f-3",
    title: "Face obscured",
    severity: "MUST_FIX",
    category: "visual",
    timestamp_start: 110.0,
    timestamp_end: null,
    evidence: { status: "unknown" },
  }, 2);
  assert.equal(outOfRange.timestamp, "unknown");
  assert.equal(outOfRange.evidenceStatus, "unknown");

  const absence = mapFindingRow({
    id: "f-4",
    title: "Missing logo",
    severity: "RECOMMENDED",
    category: "brand",
    timestamp_start: null,
    timestamp_end: null,
    evidence: { status: "unknown" },
  }, 3);
  assert.equal(absence.timestamp, "unknown");
  assert.notEqual(absence.timestamp, "Whole video");

  const grounded = mapFindingRow({
    id: "f-5",
    title: "Face obscured",
    severity: "RECOMMENDED",
    category: "visual",
    timestamp_start: 6.0,
    timestamp_end: 7.0,
    evidence: { status: "frame", frame: { timestamp_sec: 6.0, path: "frames/evidence_6.00.jpg" } },
  }, 4);
  assert.equal(grounded.timestamp, "00:06 - 00:07");
  assert.equal(grounded.evidenceStatus, "frame");
});

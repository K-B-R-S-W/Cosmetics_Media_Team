import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  formatSec,
  formatFindingTimestamp,
  mapAudioLoudness,
  mapVoiceMusic,
  extractReportWarnings,
  mapFindingRow,
  mapVideoEvent,
  mapVideoEvents,
  mapRunAudit,
  mapCtaVerdict,
  mapQuality,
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
  // The end rounds to the nearest second: a 29.28-31.99 s range must read 00:29 - 00:32.
  assert.equal(formatFindingTimestamp(29.28, 31.99), "00:29 - 00:32");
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

test("mapRunAudit maps the saved audit trail and never invents a value", () => {
  // P3.3 B2 (A8): one row per stage with model, prompt version, seconds, status.
  assert.equal(mapRunAudit(null), null);
  assert.equal(mapRunAudit(undefined), null);

  const mapped = mapRunAudit({
    started_at: "2026-11-02T10:00:00+00:00",
    finished_at: "2026-11-02T10:04:00+00:00",
    git: "81bb781",
    stages: {
      classification: { model: "gemini-3.1-pro-preview", prompt_version: "a1b2c3d4", seconds: 12.5, status: "ok" },
      qc_judge: { model: null, prompt_version: null, seconds: 61, status: "degraded" },
    },
  });

  assert.equal(mapped.git, "81bb781");
  assert.equal(mapped.startedAt, "2026-11-02T10:00:00+00:00");
  assert.equal(mapped.finishedAt, "2026-11-02T10:04:00+00:00");
  assert.equal(mapped.stages.length, 2);
  assert.deepEqual(mapped.stages[0], {
    stage: "classification",
    model: "gemini-3.1-pro-preview",
    // RUN 5n / Part 3: the label and the amber flag are derived per stage.
    modelLabel: "gemini-3.1-pro-preview",
    modelUncertain: false,
    // RUN 4 / Step 5: provider and endpoint are carried through the mapping.
    provider: "unknown",
    endpoint: "unknown",
    promptVersion: "a1b2c3d4",
    seconds: 12.5,
    status: "ok",
    skipReason: null,
  });
  // qc_judge is deterministic, so a null model is "no model", not "unknown".
  assert.equal(mapped.stages[1].model, null);
  assert.equal(mapped.stages[1].modelLabel, "no model");
  assert.equal(mapped.stages[1].modelUncertain, false);
  assert.equal(mapped.stages[1].promptVersion, "unknown");
  assert.equal(mapped.stages[1].status, "degraded");

  const empty = mapRunAudit({ stages: {} });
  assert.deepEqual(empty.stages, []);
  assert.equal(empty.git, null);
});

test("mapCtaVerdict keeps the verdict, the conflict and the confidence label", () => {
  // P3.3 B2 (A4): a conflict lowers the confidence to the label "low".
  const conflict = mapCtaVerdict({
    verdict: "unclear",
    conflict: true,
    confidence: "low",
    sources: [
      { source: "intelligence.narrative_features", polarity: "present", evidence_id: null },
      { source: "finding:Missing Call-to-Action", polarity: "missing", evidence_id: null },
    ],
  });
  assert.equal(conflict.verdict, "unclear");
  assert.equal(conflict.conflict, true);
  assert.equal(conflict.confidence, "low");
  assert.equal(conflict.sources.length, 2);
  assert.equal(conflict.sources[0].evidenceId, null);
  assert.equal(conflict.sources[1].polarity, "missing");

  const agreeing = mapCtaVerdict({ verdict: "present", conflict: false, confidence: 0.8, sources: [] });
  assert.equal(agreeing.verdict, "present");
  assert.equal(agreeing.confidence, 0.8);
  assert.deepEqual(agreeing.sources, []);

  assert.equal(mapCtaVerdict(null), null);
  assert.equal(mapCtaVerdict({ verdict: "something else" }).verdict, "unclear");
});

test("mapQuality maps the seven technical metrics and never invents a value", () => {
  // P3.4: value null means "not measured", rating null means "measured only".
  const mapped = mapQuality({
    metrics: [
      { id: "bitrate", label: "Bitrate", value: 0.02483, unit: "bppf", rating: "Poor", detail: "1.23 Mbps" },
      { id: "sharpness", label: "Sharpness", value: null, unit: "of the video", rating: null, detail: "not measured" },
      { id: "camera_shake", label: "Camera shake", value: 0.16, unit: "%", rating: null, detail: "0.79 px" },
      { id: "broken", label: "Broken", value: Number.NaN, unit: "", rating: "Excellent", detail: "" },
    ],
    resolution: { width: 1080, height: 1920, fps: 23.976 },
    seconds: 13.8,
  });

  assert.equal(mapped.metrics.length, 4);
  assert.equal(mapped.metrics[0].value, 0.02483);
  assert.equal(mapped.metrics[0].rating, "Poor");
  assert.equal(mapped.metrics[1].value, null);
  assert.equal(mapped.metrics[1].rating, null);
  assert.equal(mapped.metrics[1].detail, "not measured");
  assert.equal(mapped.metrics[2].rating, null);
  assert.equal(mapped.metrics[3].value, null);
  assert.equal(mapped.width, 1080);
  assert.equal(mapped.height, 1920);
  assert.equal(mapped.fps, 23.976);
  assert.equal(mapped.seconds, 13.8);

  assert.equal(mapQuality(null), null);
  assert.equal(mapQuality(undefined), null);
  assert.equal(mapQuality({ metrics: [] }), null);
  assert.equal(mapQuality({ metrics: "nope" }), null);
});

test("mapQuality tolerates a missing resolution and missing seconds", () => {
  const mapped = mapQuality({ metrics: [{ id: "noise", label: "Noise", value: 1.26 }] });

  assert.equal(mapped.width, null);
  assert.equal(mapped.height, null);
  assert.equal(mapped.fps, null);
  assert.equal(mapped.seconds, null);
  assert.equal(mapped.metrics[0].unit, "");
  assert.equal(mapped.metrics[0].rating, null);
});


test("the report API preserves insufficient_data and the old fallback tier", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const source = fs.readFileSync(
    path.join(here, "..", "src", "app", "api", "analyze", "[jobId]", "report", "route.js"),
    "utf8",
  );
  assert.match(source, /predictionInsufficient/);
  assert.match(source, /p25: predictionInsufficient \? null : prediction\.p25/);
  assert.match(source, /p50: predictionInsufficient \? null : prediction\.p50/);
  assert.match(source, /p75: predictionInsufficient \? null : prediction\.p75/);
  assert.match(source, /status: prediction\.status \|\| "ok"/);
  assert.match(source, /reason: prediction\.reason \|\| null/);
  assert.match(source, /ownMatchTier: prediction\.own_match_tier/);
  assert.match(source, /competitorMatchTier: prediction\.competitor_match_tier/);
  assert.match(source, /minSample: Number\(prediction\.min_sample/);
  assert.match(source, /confidence:\s*\n\s*predictionInsufficient\s*\n\s*\? null/);
});


test("mapRunAudit puts the stages in pipeline order", () => {
  const audit = {
    stages: {
      reporting: { status: "ok" },
      ocr: { status: "ok" },
      preprocessing: { status: "ok" },
      brand_review: { status: "ok" },
      something_new: { status: "ok" },
      qc_judge: { status: "ok" },
    },
  };
  const order = mapRunAudit(audit).stages.map((row) => row.stage);
  assert.deepEqual(order, ["preprocessing", "ocr", "brand_review", "qc_judge", "reporting", "something_new"]);
});

import { formatRunTime, formatRunElapsed } from "../src/app/analyzer/analyzerHelpers.js";

test("run details time is Sri Lanka local and shows the elapsed time", () => {
  assert.equal(formatRunTime("2026-12-12T08:42:53.332062+00:00"), "12 Dec 2026, 14:12:53 (Sri Lanka)");
  assert.equal(formatRunTime(null), "unknown");
  assert.equal(formatRunTime("not a date"), "unknown");
  assert.equal(formatRunElapsed("2026-12-12T08:42:53.332062+00:00", "2026-12-12T08:46:21.712997+00:00"), "3m 28s");
  assert.equal(formatRunElapsed(null, null), null);
});

test("mapVoiceMusic returns null unless the worker really measured it", () => {
  assert.equal(mapVoiceMusic(null), null);
  assert.equal(mapVoiceMusic({}), null);
  assert.equal(mapVoiceMusic({ voice_music: null }), null);
  assert.equal(mapVoiceMusic({ voice_music: { measured: false, reason: "disabled" } }), null);
  assert.equal(mapVoiceMusic({ voice_music: { measured: "yes" } }), null);
});

test("mapVoiceMusic maps a measured voice and drops numbers when there is no voice", () => {
  const withVoice = mapVoiceMusic({
    voice_music: {
      measured: true, voice_present: true, voice_active_pct: 80.6,
      voice_minus_music_db: 4.9, music_within_6db_pct: 34.3,
    },
  });
  assert.deepEqual(withVoice, { voicePresent: true, voiceActivePct: 80.6, gapDb: 4.9, within6Pct: 34.3 });

  const none = mapVoiceMusic({
    voice_music: { measured: true, voice_present: false, voice_active_pct: 0, voice_minus_music_db: 7, music_within_6db_pct: 1 },
  });
  assert.deepEqual(none, { voicePresent: false, voiceActivePct: 0, gapDb: null, within6Pct: null });

  // Junk numbers become null, never NaN or a made-up zero.
  const junk = mapVoiceMusic({ voice_music: { measured: true, voice_present: true, voice_minus_music_db: "abc" } });
  assert.equal(junk.gapDb, null);
});

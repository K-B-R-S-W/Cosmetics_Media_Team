import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  AUDIO_LOUDNESS_MAX_LUFS,
  AUDIO_LOUDNESS_MIN_LUFS,
  buildVerdictSummary,
  formatAudioLevel,
  formatClassificationLabel,
  formatVoiceMusic,
  formatCtaStatus,
  formatHistoryStatus,
  formatRepetitionRisk,
  formatUsedPoolTier,
} from "../src/app/analyzer/analyzerHelpers.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(HERE, "..", rel), "utf8");

test("buildVerdictSummary builds plain sentences and never claims a pass when degraded", () => {
  assert.equal(
    buildVerdictSummary({ mustFixCount: 0, recommendedCount: 0, reportIsDegraded: false }),
    "The checks that ran found no issues.",
  );
  assert.equal(
    buildVerdictSummary({ mustFixCount: 0, recommendedCount: 2, reportIsDegraded: false }),
    "No must-fix issues found. 2 items to check before posting.",
  );
  assert.equal(
    buildVerdictSummary({ mustFixCount: 1, recommendedCount: 0, reportIsDegraded: false }),
    "1 must-fix issue found before posting.",
  );
  assert.equal(
    buildVerdictSummary({ mustFixCount: 2, recommendedCount: 1, reportIsDegraded: false }),
    "2 must-fix issues and 1 item to check found before posting.",
  );
  const degradedEmpty = buildVerdictSummary({ mustFixCount: 0, recommendedCount: 0, reportIsDegraded: true });
  assert.match(degradedEmpty, /did not run/i);
  assert.doesNotMatch(degradedEmpty, /passed/i);

  const degradedWithChecks = buildVerdictSummary({ mustFixCount: 0, recommendedCount: 3, reportIsDegraded: true });
  assert.match(degradedWithChecks, /3 items to check/);
  assert.match(degradedWithChecks, /partial/i);

  const degradedWithFixes = buildVerdictSummary({ mustFixCount: 1, recommendedCount: 2, reportIsDegraded: true });
  assert.match(degradedWithFixes, /1 must-fix issue and 2 items to check/);
  assert.match(degradedWithFixes, /partial/i);
});

test("formatClassificationLabel renders plain type and category with no percentage, or Video type unknown", () => {
  assert.equal(
    formatClassificationLabel({ contentType: "product", productCategory: "skincare", confidence: 100 }),
    "Product video · Skincare",
  );
  assert.equal(
    formatClassificationLabel({ contentType: "ugc_review", productCategory: "haircare", confidence: 88 }),
    "UGC review · Haircare",
  );
  assert.equal(
    formatClassificationLabel({ contentType: "tutorial", productCategory: null }),
    "Tutorial",
  );
  assert.equal(formatClassificationLabel(null), "Video type unknown");
  assert.equal(formatClassificationLabel({ contentType: null, productCategory: "skincare" }), "Video type unknown");
  assert.equal(
    formatClassificationLabel({ contentType: "product", productCategory: "skincare" }, true),
    "Video type unknown",
  );
});

test("formatAudioLevel uses existing QC loudness_range thresholds (-17 to -11 LUFS)", () => {
  assert.equal(AUDIO_LOUDNESS_MIN_LUFS, -17.0);
  assert.equal(AUDIO_LOUDNESS_MAX_LUFS, -11.0);

  const good = formatAudioLevel(-14.2, -1.1);
  assert.equal(good.label, "Good volume");
  assert.equal(good.tone, "pass");
  assert.equal(good.detail, "-14.2 LUFS · -1.1 dBTP");

  const quiet = formatAudioLevel(-21.4, -4.0);
  assert.equal(quiet.label, "Mix below range");
  assert.equal(quiet.tone, "warn");
  assert.equal(quiet.detail, "-21.4 LUFS · -4 dBTP");

  const loud = formatAudioLevel(-9.5, null);
  assert.equal(loud.label, "Mix above range");
  assert.equal(loud.tone, "warn");
  assert.equal(loud.detail, "-9.5 LUFS");

  const missing = formatAudioLevel(null, null);
  assert.equal(missing.label, "Not measured");
  assert.equal(missing.tone, "neutral");
  assert.equal(missing.detail, null);
});

test("formatCtaStatus returns plain Call to action wording and hides raw confidence/polarity", () => {
  assert.deepEqual(formatCtaStatus({ verdict: "present", conflict: false, confidence: 0.92 }), {
    label: "Call to action: Found",
    tone: "pass",
    conflictText: null,
  });
  assert.deepEqual(formatCtaStatus({ verdict: "missing", conflict: false, confidence: 0.8 }), {
    label: "Call to action: Missing",
    tone: "warn",
    conflictText: null,
  });
  assert.deepEqual(
    formatCtaStatus({
      verdict: "unclear",
      conflict: true,
      confidence: "low",
      sources: [{ source: "a", polarity: "present" }, { source: "b", polarity: "missing" }],
    }),
    {
      label: "Call to action: Unclear - check manually",
      tone: "warn",
      conflictText: "Our checks disagreed",
    },
  );
  assert.equal(formatCtaStatus(null), null);
});

test("formatRepetitionRisk maps HIGH red, MODERATE amber, LOW green, and missing to Not checked", () => {
  assert.equal(formatRepetitionRisk("HIGH").label, "High");
  assert.equal(formatRepetitionRisk("HIGH").color, "var(--must-fix)");
  assert.equal(formatRepetitionRisk("MODERATE").label, "Moderate");
  assert.equal(formatRepetitionRisk("MODERATE").color, "var(--recommended)");
  assert.equal(formatRepetitionRisk("LOW").label, "Low");
  assert.equal(formatRepetitionRisk("LOW").color, "var(--pass)");
  assert.equal(formatRepetitionRisk(null).label, "Not checked");
  assert.equal(formatRepetitionRisk(null).color, "var(--text-muted)");
  assert.equal(formatRepetitionRisk(undefined).label, "Not checked");
  assert.equal(formatRepetitionRisk(undefined).color, "var(--text-muted)");
});

test("formatHistoryStatus maps degraded to Partial", () => {
  assert.equal(formatHistoryStatus("degraded"), "Partial");
  assert.equal(formatHistoryStatus("DEGRADED"), "Partial");
  assert.equal(formatHistoryStatus("completed"), "completed");
  assert.equal(formatHistoryStatus("failed"), "failed");
  assert.equal(formatHistoryStatus(null), "unknown");
});

test("formatUsedPoolTier reads the pool actually used in plain words", () => {
  assert.equal(
    formatUsedPoolTier({
      selectedPool: "competitor",
      ownMatchTier: "no_data",
      competitorMatchTier: "product_category+content_type",
    }),
    "Same category & format",
  );
  assert.equal(
    formatUsedPoolTier({
      selectedPool: "competitor",
      ownMatchTier: "no_data",
      competitorMatchTier: "content_type",
    }),
    "Same format",
  );
  assert.equal(
    formatUsedPoolTier({
      selectedPool: "own",
      ownMatchTier: "platform_only",
      competitorMatchTier: "product_category+content_type",
    }),
    "All posts on platform",
  );
  assert.equal(
    formatUsedPoolTier({
      ownPoolSize: 0,
      competitorPoolSize: 40,
      minSample: 10,
      ownMatchTier: "no_data",
      competitorMatchTier: "content_type",
    }),
    "Same format",
  );
  assert.equal(formatUsedPoolTier({ ownMatchTier: "no_data", competitorMatchTier: "insufficient" }), "Not enough data");
});

test("Stage 3 UI source checks: single verdict, plain findings, CTA, and AI suggestions below findings", () => {
  const verdict = read("src/app/analyzer/components/ReportVerdictSection.jsx");
  assert.doesNotMatch(verdict, /verdict-tone-badge/, "duplicate verdict pill removed");
  assert.match(verdict, />Must fix</);
  assert.match(verdict, />To check</);
  assert.match(
    verdict,
    /data-testid="verdict-check-count"[\s\S]*?color:\s*"var\(--recommended\)"/,
    "To check count is amber, not pink",
  );

  const findings = read("src/app/analyzer/components/ReportFindingsSection.jsx");
  assert.match(findings, /What to fix before posting/);
  assert.match(findings, /findings-group-must-fix/);
  assert.match(findings, /findings-group-to-check/);
  assert.doesNotMatch(findings, /Safe zones, typography/);
  assert.doesNotMatch(findings, /CTA verdict:/);
  assert.doesNotMatch(findings, /sources disagree/);
  assert.match(findings, /\{aiSuggestionsSlot\}/);

  const page = read("src/app/analyzer/page.jsx");
  const findingsIdx = page.indexOf("<ReportFindingsSection");
  const aiIdx = page.indexOf('data-testid="ai-suggestions"');
  assert.ok(findingsIdx > 0 && aiIdx > findingsIdx, "AI suggestions moved below findings");
});

test("formatVoiceMusic states the measured gap and nothing when it was not measured", () => {
  assert.equal(formatVoiceMusic(null), null);
  assert.equal(formatVoiceMusic(undefined), null);
  assert.deepEqual(formatVoiceMusic({ voicePresent: false }), { lines: ["No voice detected"] });
  assert.deepEqual(
    formatVoiceMusic({ voicePresent: true, gapDb: 4.8, within6Pct: 34.7 }).lines,
    ["Voice 4.8 dB above the music", "Music within 6 dB of the voice for 35% of speech"],
  );
  assert.deepEqual(
    formatVoiceMusic({ voicePresent: true, gapDb: -2, within6Pct: null }).lines,
    ["Music 2.0 dB louder than the voice"],
  );
  // A voice with no usable numbers shows nothing rather than an invented line.
  assert.equal(formatVoiceMusic({ voicePresent: true, gapDb: null, within6Pct: null }), null);
});

test("the old whole-mix wording no longer reads like a voice-level verdict", () => {
  assert.notEqual(formatAudioLevel(-21.4, null).label, "Too quiet");
  assert.notEqual(formatAudioLevel(-9.5, null).label, "Too loud");
});

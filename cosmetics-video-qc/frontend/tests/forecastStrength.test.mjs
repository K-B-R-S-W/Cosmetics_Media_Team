import test from "node:test";
import assert from "node:assert/strict";
import {
  ESTIMATE_STRENGTH_THRESHOLDS,
  ACCURACY_READING_THRESHOLDS,
  evaluateEstimateStrength,
  formatAccuracyReading,
} from "../src/lib/forecastStrength.js";

test("evaluateEstimateStrength returns null level and null repetitionNote when missing or insufficient", () => {
  const missing = evaluateEstimateStrength(null);
  assert.equal(missing.level, null);
  assert.equal(missing.repetitionNote, null);

  const insufficient = evaluateEstimateStrength({ status: "insufficient_data", noveltyRisk: "HIGH" });
  assert.equal(insufficient.level, null);
  assert.equal(insufficient.repetitionNote, null);
});

test("evaluateEstimateStrength rates High for >=30 posts with exact category+format match", () => {
  const res = evaluateEstimateStrength({
    status: "ok",
    selectedPoolSize: ESTIMATE_STRENGTH_THRESHOLDS.HIGH_MIN_POOL,
    ownPoolSize: 30,
    minSample: 10,
    ownMatchTier: "product_category+content_type",
    noveltyRisk: "LOW",
  });
  assert.equal(res.level, "High");
  assert.match(res.reason, /30 similar posts/);
  assert.equal(res.repetitionNote, null);
});

test("evaluateEstimateStrength keeps noveltyRisk separate from strength and returns repetitionNote for HIGH/MODERATE", () => {
  const highRisk = evaluateEstimateStrength({
    status: "ok",
    selectedPoolSize: 50,
    competitorMatchTier: "product_category+content_type",
    noveltyRisk: "HIGH",
  });
  assert.equal(highRisk.level, "High");
  assert.equal(
    highRisk.repetitionNote,
    "Very similar to a recent post. The forecast already lowers the estimate for this.",
  );

  const moderateRisk = evaluateEstimateStrength({
    status: "ok",
    selectedPoolSize: 20,
    competitorMatchTier: "content_type",
    noveltyRisk: "MODERATE",
  });
  assert.equal(moderateRisk.level, "Medium");
  assert.equal(
    moderateRisk.repetitionNote,
    "Some overlap with a recent post. The forecast already adjusts slightly for this.",
  );

  const lowRisk = evaluateEstimateStrength({
    status: "ok",
    selectedPoolSize: 20,
    competitorMatchTier: "content_type",
    noveltyRisk: "LOW",
  });
  assert.equal(lowRisk.level, "Medium");
  assert.equal(lowRisk.repetitionNote, null);
});

test("evaluateEstimateStrength handles unknown match tier with >=15 posts as Match type unknown, never small group", () => {
  const unknownLarge = evaluateEstimateStrength({
    status: "ok",
    selectedPoolSize: 42,
    noveltyRisk: "LOW",
  });
  assert.equal(unknownLarge.level, "Low");
  assert.equal(unknownLarge.reason, "Match type unknown (42 posts)");
  assert.doesNotMatch(unknownLarge.reason, /Small comparison group/i);

  const unknownBoundary = evaluateEstimateStrength({
    status: "ok",
    selectedPoolSize: 15,
    competitorMatchTier: "unexpected_tier",
  });
  assert.equal(unknownBoundary.level, "Low");
  assert.equal(unknownBoundary.reason, "Match type unknown (15 posts)");
});

test("evaluateEstimateStrength rates Low for small pool, platform_only, and fallback_pool", () => {
  const small = evaluateEstimateStrength({
    status: "ok",
    selectedPoolSize: 12,
    competitorMatchTier: "product_category+content_type",
    noveltyRisk: "LOW",
  });
  assert.equal(small.level, "Low");
  assert.match(small.reason, /Small comparison group \(12 similar posts\)/);

  const broad = evaluateEstimateStrength({
    status: "ok",
    selectedPoolSize: 80,
    competitorMatchTier: "platform_only",
    noveltyRisk: "LOW",
  });
  assert.equal(broad.level, "Low");
  assert.match(broad.reason, /broad match/);

  const fallback = evaluateEstimateStrength({
    status: "ok",
    selectedPoolSize: 50,
    competitorMatchTier: "fallback_pool",
    noveltyRisk: "LOW",
  });
  assert.equal(fallback.level, "Low");
  assert.match(fallback.reason, /default pool/);
});

test("formatAccuracyReading uses 'On average off by ~X%' and enforces <5, 5..9 early, >=10 standard", () => {
  assert.equal(ACCURACY_READING_THRESHOLDS.MIN_LINKED_POSTS, 5);
  assert.equal(ACCURACY_READING_THRESHOLDS.STANDARD_LINKED_POSTS, 10);

  const zero = formatAccuracyReading(null, 0);
  assert.equal(zero.status, "insufficient");
  assert.equal(zero.label, "Not enough real results yet");
  assert.match(zero.detail, /0 of 5/);

  const four = formatAccuracyReading(18.2, 4);
  assert.equal(four.status, "insufficient");
  assert.equal(four.label, "Not enough real results yet");
  assert.match(four.detail, /4 of 5/);

  const five = formatAccuracyReading(22.44, 5);
  assert.equal(five.status, "early");
  assert.equal(five.isEarlyReading, true);
  assert.equal(five.label, "On average off by ~22.4%");
  assert.equal(five.detail, "Early reading — based on 5 linked posts");

  const nine = formatAccuracyReading(19.0, 9);
  assert.equal(nine.status, "early");
  assert.equal(nine.isEarlyReading, true);

  const ten = formatAccuracyReading(14.6, 10);
  assert.equal(ten.status, "ready");
  assert.equal(ten.isEarlyReading, false);
  assert.equal(ten.label, "On average off by ~14.6%");
  assert.equal(ten.detail, "Based on 10 linked posts");
});

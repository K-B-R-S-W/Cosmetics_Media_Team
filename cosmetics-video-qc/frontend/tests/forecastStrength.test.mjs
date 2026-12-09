import test from "node:test";
import assert from "node:assert/strict";
import {
  ESTIMATE_STRENGTH_THRESHOLDS,
  ACCURACY_READING_THRESHOLDS,
  evaluateEstimateStrength,
  formatAccuracyReading,
} from "../src/lib/forecastStrength.js";

test("evaluateEstimateStrength returns null level when prediction is missing or insufficient", () => {
  assert.equal(evaluateEstimateStrength(null).level, null);
  assert.equal(evaluateEstimateStrength({ status: "insufficient_data" }).level, null);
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
});

test("evaluateEstimateStrength rates Medium for 15..29 exact or >=15 format-level match", () => {
  const exactMedium = evaluateEstimateStrength({
    status: "ok",
    selectedPoolSize: 20,
    competitorMatchTier: "product_category+content_type",
    noveltyRisk: "MODERATE",
  });
  assert.equal(exactMedium.level, "Medium");

  const formatMedium = evaluateEstimateStrength({
    status: "ok",
    selectedPoolSize: 45,
    competitorMatchTier: "content_type",
    noveltyRisk: "LOW",
  });
  assert.equal(formatMedium.level, "Medium");
  assert.match(formatMedium.reason, /same format/);
});

test("evaluateEstimateStrength rates Low for small pool, platform_only, fallback_pool, or HIGH novelty risk", () => {
  assert.equal(
    evaluateEstimateStrength({
      status: "ok",
      selectedPoolSize: 12,
      competitorMatchTier: "product_category+content_type",
      noveltyRisk: "LOW",
    }).level,
    "Low",
  );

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

  const repetitive = evaluateEstimateStrength({
    status: "ok",
    selectedPoolSize: 50,
    competitorMatchTier: "product_category+content_type",
    noveltyRisk: "HIGH",
  });
  assert.equal(repetitive.level, "Low");
  assert.match(repetitive.reason, /Very similar to a recent post/);
});

test("formatAccuracyReading enforces <5 insufficient, 5..9 early reading, >=10 standard", () => {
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
  assert.equal(five.label, "Typically off by ~22.4%");
  assert.equal(five.detail, "Early reading — based on 5 linked posts");

  const nine = formatAccuracyReading(19.0, 9);
  assert.equal(nine.status, "early");
  assert.equal(nine.isEarlyReading, true);

  const ten = formatAccuracyReading(14.6, 10);
  assert.equal(ten.status, "ready");
  assert.equal(ten.isEarlyReading, false);
  assert.equal(ten.label, "Typically off by ~14.6%");
  assert.equal(ten.detail, "Based on 10 linked posts");
});

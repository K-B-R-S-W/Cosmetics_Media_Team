import test from "node:test";
import assert from "node:assert/strict";

import {
  compressedGrowth,
  growthPercent,
  sharedGrowthMax,
  sparklineGeometry,
} from "../src/lib/sparklineScale.js";

const geometry = (points, max) => sparklineGeometry(points, {
  scale: { mode: "growth", max },
  width: 92,
  height: 24,
  pad: 3,
});

test("V4 growth percent is anchored at the first reading", () => {
  assert.equal(growthPercent(1100, 1000), 10);
  assert.equal(growthPercent(1000, 0), 0, "a zero baseline is 0 growth, not NaN/Infinity");
  assert.equal(compressedGrowth(1000, 0), 0);
});

test("V4 a flat series stays on the baseline and has finite coordinates", () => {
  const flat = geometry([100, 100, 100], 1);
  assert.equal(flat.points.length, 3);
  assert.equal(flat.end.y, 21, "flat growth sits at the bottom of the shared axis");
  for (const point of flat.points) {
    assert.ok(Number.isFinite(point.x));
    assert.ok(Number.isFinite(point.y));
  }
});

test("V4 small and large growth draw clearly different end heights", () => {
  const small = [1000, 1003];
  const large = [1000, 131000];
  const max = sharedGrowthMax([small, large]);

  const smallGeometry = geometry(small, max);
  const largeGeometry = geometry(large, max);

  assert.ok(smallGeometry.end.y > largeGeometry.end.y + 5, "the small mover is visibly flatter");
  assert.equal(largeGeometry.end.y, 3, "the largest series ends at the top of the shared axis");
  assert.ok(Number.isFinite(smallGeometry.end.y));
  assert.ok(Number.isFinite(largeGeometry.end.y));
});

test("V4 x4 sits between the small and largest movers on the same axis", () => {
  const max = sharedGrowthMax([[1000, 1003], [1000, 4000], [1000, 131000]]);
  const small = geometry([1000, 1003], max);
  const x4 = geometry([1000, 4000], max);
  const x131 = geometry([1000, 131000], max);

  assert.ok(small.end.y > x4.end.y);
  assert.ok(x4.end.y > x131.end.y);
  assert.equal(x131.end.y, 3);
});

test("V4 zero or missing start values never produce NaN", () => {
  const zero = geometry([0, 100, 500], 1);
  const missing = geometry([null, 100, 500], 1);

  assert.equal(zero.empty, false);
  assert.equal(missing.empty, false);
  for (const result of [zero, missing]) {
    for (const point of result.points) {
      assert.ok(Number.isFinite(point.x), "x is finite");
      assert.ok(Number.isFinite(point.y), "y is finite");
    }
    assert.ok(Number.isFinite(result.end.y));
  }
});

test("V4 fewer than two known readings still return the empty placeholder", () => {
  assert.equal(geometry([null, 100], 1).empty, true);
  assert.equal(geometry([], 1).empty, true);
});

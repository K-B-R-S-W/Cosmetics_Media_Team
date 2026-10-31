import test from "node:test";
import assert from "node:assert/strict";
import { rankCtas } from "../src/lib/ctaMetrics.js";

test("CTA rankings normalize, count, and tie-break deterministically", () => {
  assert.deepEqual(rankCtas([]), []);
  assert.deepEqual(rankCtas([
    { ctaText: " Shop   now " }, { ctaText: "shop NOW" },
    { ctaText: "Learn more" }, { ctaText: "Buy now" }, { ctaText: "  " },
  ]), [
    { label: "SHOP NOW", count: 2 },
    { label: "BUY NOW", count: 1 },
    { label: "LEARN MORE", count: 1 },
  ]);
});

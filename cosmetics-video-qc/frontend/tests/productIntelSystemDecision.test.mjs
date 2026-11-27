import test from "node:test";
import assert from "node:assert/strict";

import { buildReviewQueue } from "../src/lib/productIntel/data.js";
import { computeKpis, isSystemDecision, SYSTEM_REVIEWER_ID } from "../src/lib/productIntel/kpi.js";

const SENTINEL = "00000000-0000-0000-0000-000000000000";

function systemMatch(extra = {}) {
  return {
    id: "m-rule",
    own_variant_id: "own-1",
    store_id: "s1",
    offer_id: "offer-1",
    state: "accepted",
    confidence: "confirmed",
    reason: "strong_name",
    reviewed_by: SENTINEL,
    system_rule: "name_confirmed",
    evidence: { edition: { relation: "same" } },
    ...extra,
  };
}

test("the sentinel reviewer id is never treated as a person", () => {
  assert.equal(SYSTEM_REVIEWER_ID, SENTINEL);
  assert.equal(isSystemDecision(systemMatch()), true);
  assert.equal(isSystemDecision({ reviewed_by: "4f4f4f4f-1111-2222-3333-444444444444", system_rule: null }), false);
});

test("a sentinel decision counts as a rule in the verification breakdown, never as a reviewer", () => {
  const own = [{ id: "own-1", title: "CeraVe Cream", brand_key: "cerave" }];
  const offers = {
    "offer-1": { id: "offer-1", store_id: "s1", price_lkr: 1000, stock_state: "in_stock", currency: "LKR" },
  };
  const result = computeKpis(
    own,
    { "own-1": [systemMatch()] },
    offers,
    {
      storeHealth: [{ store_id: "s1", has_complete_full_scan: true }],
      storeIds: ["s1"],
    },
  );
  assert.equal(result.verification.rule, 1);
  assert.equal(result.verification.reviewer, 0);
  assert.equal(result.verification.total, 1);
});

test("a decision by a real person still counts as a reviewer", () => {
  const own = [{ id: "own-1", title: "CeraVe Cream", brand_key: "cerave" }];
  const offers = {
    "offer-1": { id: "offer-1", store_id: "s1", price_lkr: 1000, stock_state: "in_stock", currency: "LKR" },
  };
  const result = computeKpis(
    own,
    { "own-1": [systemMatch({ reviewed_by: "4f4f4f4f-1111-2222-3333-444444444444", system_rule: null })] },
    offers,
    {
      storeHealth: [{ store_id: "s1", has_complete_full_scan: true }],
      storeIds: ["s1"],
    },
  );
  assert.equal(result.verification.rule, 0);
  assert.equal(result.verification.reviewer, 1);
});

test("a rule decision is labelled System in the review queue, never as a person", () => {
  const rows = buildReviewQueue({
    matches: [systemMatch()],
    ownVariants: [{ id: "own-1", title: "CeraVe Cream" }],
    ownProducts: [],
    offers: [{ id: "offer-1", store_id: "s1", title: "CeraVe Cream", source_url: "https://shop/p" }],
    stores: [{ id: "s1", domain: "kikibeauty.lk" }],
    includeDecided: true,
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].decided_by, "System");
  assert.notEqual(rows[0].decided_by, "A reviewer");
});

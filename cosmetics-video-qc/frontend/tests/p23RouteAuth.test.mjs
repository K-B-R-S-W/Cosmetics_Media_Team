import test from "node:test";
import assert from "node:assert/strict";

import { evaluateRequest } from "../src/lib/supabaseAuthMiddleware.js";

/**
 * P23 — removing the extra admin key must not remove authentication. The Supabase session
 * is enforced by middleware for every API path below.
 */
const CHANGED_ROUTES = [
  "/api/competitors",
  "/api/competitors/kpi",
  "/api/competitors/kpi/targets",
  "/api/competitors/kpi/import",
  "/api/settings/competitors",
];

test("P23 an unauthenticated request to each changed route is still 401", () => {
  for (const pathname of CHANGED_ROUTES) {
    const decision = evaluateRequest({ pathname, user: null, hasEnv: true });
    assert.equal(decision.type, "json", pathname);
    assert.equal(decision.status, 401, pathname);
    assert.equal(decision.body.error, "Authentication required", pathname);
  }
});

test("P23 a signed-in request passes middleware for every changed route", () => {
  for (const pathname of CHANGED_ROUTES) {
    const decision = evaluateRequest({ pathname, user: { id: "user-1" }, hasEnv: true });
    assert.equal(decision.type, "next", pathname);
  }
});

test("P28 the ad details route is authenticated too", () => {
  const decision = evaluateRequest({ pathname: "/api/competitors/ads/abc-123", user: null, hasEnv: true });
  assert.equal(decision.status, 401);
});

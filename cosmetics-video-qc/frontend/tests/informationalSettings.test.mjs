/**
 * RUN 11 / F-15: two Settings fields are informational, and the UI says so.
 *
 * The run-10 audit found that rules_compat.cost_block() is never called, so
 * monthly_budget_ceiling and primary_vision_model are stored but enforce nothing
 * (the model is resolved from GEMINI_MODEL in agents/base.py). The brief says: do NOT
 * wire enforcement, mark them clearly. This pins the marking so a later edit cannot
 * quietly make them look enforced.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const settings = fs.readFileSync(
  new URL("../src/app/settings/page.jsx", import.meta.url),
  "utf8",
);

test("the monthly ceiling is marked Not enforced with a plain explanation", () => {
  assert.match(settings, /Not enforced/);
  assert.match(settings, /No backend job reads this ceiling/i);
  assert.match(settings, /daily cap and per-run caps are the enforced limits/i);
});

test("the model routing block is presented as read-only, sourced from the environment", () => {
  assert.match(settings, /Read-only/i);
  assert.match(settings, /backend\/\.env/);
  assert.match(settings, /Change them in the environment file, not here/i);
});

test("nothing in the UI claims the monthly ceiling blocks spending", () => {
  // A future edit that adds "blocks new jobs" next to the ceiling would be a lie.
  const start = settings.indexOf("MONTHLY BUDGET CEILING");
  const end = settings.indexOf("Automated Model Fallback Routing");
  const ceilingBlock = settings.slice(start, end);
  assert.ok(start > 0 && end > start, "the ceiling block must exist");
  assert.doesNotMatch(ceilingBlock, /blocks new (jobs|analyses)/i);
  // "Not enforced" is the only place the word appears; the explanation uses "enforced"
  // only to name the limits that ARE real.
  assert.match(ceilingBlock, /Not enforced/);
});

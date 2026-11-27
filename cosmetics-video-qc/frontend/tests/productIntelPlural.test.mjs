import test from "node:test";
import assert from "node:assert/strict";

import { plural } from "../src/lib/productIntel/format.js";

test("a single count is singular", () => {
  assert.equal(plural(1, "offer"), "1 offer");
  assert.equal(plural(1, "store"), "1 store");
});

test("zero and many are plural", () => {
  assert.equal(plural(0, "offer"), "0 offers");
  assert.equal(plural(2, "store"), "2 stores");
  assert.equal(plural(1234, "offer"), "1,234 offers");
});

test("a missing count is an em dash with the plural word", () => {
  assert.equal(plural(undefined, "offer"), "— offers");
});

test("an irregular plural can be supplied", () => {
  assert.equal(plural(2, "match", "matches"), "2 matches");
  assert.equal(plural(1, "match", "matches"), "1 match");
});

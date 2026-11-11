import test from "node:test";
import assert from "node:assert/strict";

import { preventResurrection } from "../src/lib/competitorActive.js";

const base = { name: "beautyharbour.lk", platform: "youtube", is_active: true };

test("P33 a superseded inactive duplicate cannot be reactivated while another row is active", () => {
  const records = [{ ...base, handle: "https://www.youtube.com" }];
  const existing = [
    { name: "beautyharbour.lk", platform: "youtube", handle: "https://www.youtube.com", is_active: false },
    { name: "beautyharbour.lk", platform: "youtube", handle: "https://www.youtube.com/channel/UC1", is_active: true },
  ];
  assert.equal(preventResurrection(records, existing)[0].is_active, false);
});

test("P33 the active row and a brand new link keep their active flag", () => {
  const existing = [
    { name: "beautyharbour.lk", platform: "youtube", handle: "https://www.youtube.com", is_active: false },
    { name: "beautyharbour.lk", platform: "youtube", handle: "https://www.youtube.com/channel/UC1", is_active: true },
  ];
  const records = [
    { ...base, handle: "https://www.youtube.com/channel/UC1" },
    { name: "newbrand.lk", platform: "youtube", handle: "https://www.youtube.com/@new", is_active: true },
  ];
  assert.deepEqual(preventResurrection(records, existing).map((row) => row.is_active), [true, true]);
});

test("P33 when the platform has no active row the submitted row may activate", () => {
  const existing = [
    { name: "beautyharbour.lk", platform: "youtube", handle: "https://www.youtube.com", is_active: false },
  ];
  const records = [{ ...base, handle: "https://www.youtube.com" }];
  assert.equal(preventResurrection(records, existing)[0].is_active, true);
});

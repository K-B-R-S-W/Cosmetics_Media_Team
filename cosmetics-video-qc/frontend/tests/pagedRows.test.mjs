import test from "node:test";
import assert from "node:assert/strict";

import { pagedRows } from "../src/lib/pagedRows.js";

/** A fake query that behaves like the API: it never returns more than `cap` rows. */
function fakeTable(total, cap = 1000) {
  const all = Array.from({ length: total }, (_, index) => ({ id: index }));
  return () => ({ range: async (from, to) => ({ data: all.slice(from, Math.min(to, from + cap - 1) + 1), error: null }) });
}

test("pagedRows reads past the 1000-row API cap", async () => {
  const rows = await pagedRows(fakeTable(2228));
  assert.equal(rows.length, 2228);
  assert.equal(new Set(rows.map((row) => row.id)).size, 2228);
});

test("pagedRows stops on a short page and on an empty table", async () => {
  assert.equal((await pagedRows(fakeTable(1000))).length, 1000);
  assert.equal((await pagedRows(fakeTable(0))).length, 0);
});

test("pagedRows throws the query error instead of returning a partial list", async () => {
  const failing = () => ({ range: async () => ({ data: null, error: { message: "boom" } }) });
  await assert.rejects(() => pagedRows(failing), /boom/);
});

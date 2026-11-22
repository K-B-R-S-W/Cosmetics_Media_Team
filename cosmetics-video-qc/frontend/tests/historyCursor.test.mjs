import test from "node:test";
import assert from "node:assert/strict";

import {
  HISTORY_PAGE_SIZE,
  cursorFilter,
  decodeHistoryCursor,
  encodeCursor,
  encodeHistoryCursor,
  pageAfterCursor,
} from "../src/lib/historyCursor.js";

// RUN 2 / W4. created_at is not unique, so the cursor must carry the id and the
// predicate must use the tuple. These tests page a dataset that has ties and
// assert no row is skipped or repeated.

function rowsFor(total) {
  // Every third row shares a timestamp with its neighbour: the tie case.
  return Array.from({ length: total }, (_, i) => {
    const bucket = Math.floor(i / 3);
    return {
      id: `00000000-0000-4000-8000-${String(1000 - i).padStart(12, "0")}`,
      created_at: `2026-11-${String(20 - bucket).padStart(2, "0")}T10:00:00.000Z`,
    };
  });
}

function walk(rows, pageSize) {
  const seen = [];
  let cursor = null;
  for (let guard = 0; guard < 100; guard += 1) {
    const page = pageAfterCursor(rows, cursor, pageSize);
    if (page.length === 0) break;
    seen.push(...page);
    const last = page[page.length - 1];
    cursor = page.length < pageSize ? null : { createdAt: last.created_at, id: last.id };
    if (!cursor) break;
  }
  return seen;
}

test("the default page size is 50", () => {
  assert.equal(HISTORY_PAGE_SIZE, 50);
});

test("paging walks every row exactly once, including ties", () => {
  const rows = rowsFor(23);
  const seen = walk(rows, 5);
  assert.equal(seen.length, 23);
  assert.equal(new Set(seen.map((r) => r.id)).size, 23, "no row repeated");
});

test("no row is lost when several share a created_at", () => {
  const sameDate = "2026-11-20T10:00:00.000Z";
  const rows = [
    { id: "a", created_at: sameDate },
    { id: "b", created_at: sameDate },
    { id: "c", created_at: sameDate },
  ];
  const first = pageAfterCursor(rows, null, 2);
  assert.deepEqual(first.map((r) => r.id), ["c", "b"], "descending by id inside the tie");
  const next = pageAfterCursor(rows, { createdAt: sameDate, id: "b" }, 2);
  assert.deepEqual(next.map((r) => r.id), ["a"], "the tie continues, nothing skipped");
});

test("an older page never returns a newer row", () => {
  const rows = rowsFor(10);
  const firstPage = pageAfterCursor(rows, null, 4);
  const cursor = { createdAt: firstPage.at(-1).created_at, id: firstPage.at(-1).id };
  const secondPage = pageAfterCursor(rows, cursor, 4);
  const firstIds = new Set(firstPage.map((r) => r.id));
  for (const row of secondPage) {
    assert.equal(firstIds.has(row.id), false, "a row repeated across pages");
  }
  assert.ok(
    secondPage.every((r) => r.created_at <= cursor.createdAt),
    "older pages must not contain newer rows",
  );
});

test("encode/decode round-trips and rejects junk", () => {
  const cursor = encodeCursor("2026-11-20T10:00:00.000Z", "abc-123");
  assert.equal(cursor, "2026-11-20T10:00:00.000Z_abc-123");
  assert.deepEqual(decodeHistoryCursor(cursor), {
    createdAt: "2026-11-20T10:00:00.000Z",
    id: "abc-123",
  });
  assert.equal(decodeHistoryCursor(""), null);
  assert.equal(decodeHistoryCursor("no-separator"), null);
  assert.equal(decodeHistoryCursor("not-a-date_id"), null);
  assert.equal(decodeHistoryCursor("2026-11-20T10:00:00.000Z_"), null);
});

test("a short page means there is no next cursor", () => {
  const rows = rowsFor(7);
  assert.equal(encodeHistoryCursor(rows.slice(0, 5), 5) !== null, true);
  assert.equal(encodeHistoryCursor(rows, 50), null, "fewer rows than the limit ends the list");
});

test("the SQL predicate uses the tuple, not created_at alone", () => {
  const filter = cursorFilter({ createdAt: "2026-11-20T10:00:00.000Z", id: "abc" });
  assert.match(filter, /created_at\.lt\.2026-11-20T10:00:00\.000Z/);
  assert.match(filter, /and\(created_at\.eq\.2026-11-20T10:00:00\.000Z,id\.lt\.abc\)/);
  assert.equal(cursorFilter(null), null);
});

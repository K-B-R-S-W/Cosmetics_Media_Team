import test from "node:test";
import assert from "node:assert/strict";

import { buildRows, parseRange, toCsv } from "../src/lib/team/timeReport.js";

const users = [
  { id: "a", email: "nimal@example.com", app_metadata: { department: "marketing" } },
  { id: "b", email: "kasun@example.com", app_metadata: { department: "purchasing" }, banned_until: "2999-01-01" },
  { id: "o", email: "boss@example.com", email_confirmed_at: "x" },
];
const activity = [
  { user_id: "a", day: "2026-12-16", minutes: 75, first_seen: "2026-12-16T03:22:00Z", last_seen: "2026-12-16T12:01:00Z" },
  { user_id: "b", day: "2026-12-17", minutes: 5, first_seen: "2026-12-17T03:00:00Z", last_seen: "2026-12-17T03:05:00Z" },
  { user_id: "o", day: "2026-12-17", minutes: 99, first_seen: "2026-12-17T03:00:00Z", last_seen: "2026-12-17T05:00:00Z" },
  { user_id: "gone", day: "2026-12-15", minutes: 2, first_seen: "2026-12-15T03:00:00Z", last_seen: "2026-12-15T03:02:00Z" },
];

test("rows are newest first, in Sri Lanka time, without the owner, with blocked people kept", () => {
  const rows = buildRows(activity, users, "boss@example.com");
  assert.deepEqual(rows.map((row) => row.email), ["kasun@example.com", "nimal@example.com", "Deleted account"]);
  assert.equal(rows[1].firstSeen, "8:52 AM");
  assert.equal(rows[1].lastSeen, "5:31 PM");
  assert.equal(rows[1].department, "Digital Marketing");
});

test("the range must be valid, ordered and at most a year", () => {
  assert.deepEqual(parseRange("2026-12-01", "2026-12-17"), { from: "2026-12-01", to: "2026-12-17" });
  for (const [from, to] of [[null, "2026-12-17"], ["2026-02-31", "2026-12-17"], ["2026-12-17", "2026-12-01"], ["2020-01-01", "2026-12-17"]]) {
    assert.throws(() => parseRange(from, to), { status: 400 });
  }
});

test("the CSV has a header, a BOM, and no live formulas", () => {
  const csv = toCsv([{ day: "2026-12-16", email: "=cmd@x.lk", department: "IT", minutes: 90, firstSeen: "8:52 AM", lastSeen: "5:31 PM" }]);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.match(csv, /Date,Email,Department,Minutes,Hours,First seen,Last seen\r\n/);
  assert.match(csv, /2026-12-16,'=cmd@x.lk,IT,90,1.50,8:52 AM,5:31 PM\r\n/);
});

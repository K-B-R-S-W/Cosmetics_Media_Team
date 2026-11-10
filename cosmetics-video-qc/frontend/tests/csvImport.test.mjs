import test from "node:test";
import assert from "node:assert/strict";

import {
  KPI_METRICS,
  buildRows,
  diffAgainstStored,
  parseCsv,
  parseDate,
  parseHeader,
  parseNumber,
  previewRows,
} from "../src/lib/csvImport.js";

const HEADER = ["Date", "Views", "Reach", "Spend"];

function mapped(rows) {
  return buildRows({
    header: HEADER,
    rows,
    dateColumn: 0,
    platform: "instagram",
    account: "Cosmetics.lk",
    mappings: [
      { column: 1, metric: "views" },
      { column: 2, metric: "reach" },
      { column: 3, metric: "ad_spend" },
    ],
  });
}

test("P14 a UTF-8 BOM is stripped from the first header cell", () => {
  const rows = parseCsv("\uFEFFDate,Views\n2026-11-01,100\n");
  assert.deepEqual(parseHeader(rows), ["Date", "Views"]);
});

test("P14 quoted fields keep commas, quotes and newlines", () => {
  const rows = parseCsv('a,b\n"x,y","he said ""hi"""\n"line1\nline2",z\n');
  assert.deepEqual(rows[1], ["x,y", 'he said "hi"']);
  assert.deepEqual(rows[2], ["line1\nline2", "z"]);
  assert.equal(parseCsv("a,b\r\n1,2\r\n").length, 2);
});

test("P14 thousands separators and currency are read as one number", () => {
  assert.equal(parseNumber("1,234"), 1234);
  assert.equal(parseNumber("1,234,567.89"), 1234567.89);
  assert.equal(parseNumber("₹1,234.50"), 1234.5);
  assert.equal(parseNumber("Rs. 12,000"), 12000);
  assert.equal(parseNumber("1 234"), 1234);
  assert.equal(parseNumber("1234.5"), 1234.5);
  assert.equal(parseNumber("12%"), 12);
});

test("P14 money keeps the entered value: no conversion, no rounding", () => {
  assert.equal(parseNumber("75000.50"), 75000.5);
  assert.equal(parseNumber("0.1"), 0.1);
});

test("P14 a non-number is null, and an empty cell is null (never 0)", () => {
  assert.equal(parseNumber("abc"), null);
  assert.equal(parseNumber(""), null);
  assert.equal(parseNumber("   "), null);
  assert.equal(parseNumber(null), null);
  assert.equal(parseNumber(undefined), null);
});

test("P14 both supported date formats, and nothing else", () => {
  assert.equal(parseDate("2026-11-09"), "2026-11-09");
  assert.equal(parseDate("2026/11/09"), "2026-11-09");
  assert.equal(parseDate("9 Nov 2026"), "2026-11-09");
  assert.equal(parseDate("09 November 2026"), "2026-11-09");
  assert.equal(parseDate("Nov 9, 2026"), "2026-11-09");
  assert.equal(parseDate("31/12/2026"), null, "day-first slashes are ambiguous, so not guessed");
  assert.equal(parseDate("2026-02-31"), null, "no such date");
  assert.equal(parseDate(""), null);
});

test("P14 duplicate rows inside one file are reported, not imported twice", () => {
  const result = mapped([
    ["2026-11-01", "100", "50", "10"],
    ["2026-11-01", "200", "60", "11"],
  ]);
  assert.equal(result.rows.filter((row) => row.metric === "views").length, 1);
  assert.equal(result.rows.find((row) => row.metric === "views").value, 100);
  assert.equal(result.errors.length, 3);
  assert.ok(result.errors.some((error) => error.includes("duplicate views for 2026-11-01")));
  assert.ok(result.errors[0].startsWith("Row 3:"));
});

test("P14 an empty value cell yields no row, while the other columns still import", () => {
  const result = mapped([["2026-11-02", "", "75", ""]]);
  assert.deepEqual(result.rows.map((row) => [row.metric, row.value]), [["reach", 75]]);
  assert.equal(result.errors.length, 0);
});

test("P14 a bad number or date is an error on that row, never a silent skip", () => {
  const bad = mapped([["2026-11-03", "one thousand", "80", "3"]]);
  assert.ok(bad.errors.some((error) => error.includes("not a number")));
  assert.deepEqual(bad.rows.map((row) => row.metric), ["reach", "ad_spend"]);

  const noDate = mapped([["3/11/2026", "1", "2", "3"]]);
  assert.ok(noDate.errors.some((error) => error.includes("not a supported format")));
});

test("P14 the mapping needs a date column, a value column, a platform and an account", () => {
  const result = buildRows({ header: HEADER, rows: [], mappings: [] });
  assert.ok(result.errors.some((error) => error.includes("Choose the date column")));
  assert.ok(result.errors.some((error) => error.includes("Map at least one value column")));
  assert.ok(result.errors.some((error) => error.includes("Choose a platform")));
  assert.ok(result.errors.some((error) => error.includes("Choose an account")));
});

test("P14 only the ten supported metric names are accepted", () => {
  for (const name of ["views", "reach", "viewers", "content_interactions", "link_clicks", "profile_visits", "follows", "ad_spend", "messaging_conversations", "ad_reach"]) {
    assert.ok(KPI_METRICS.includes(name));
  }
  const result = buildRows({
    header: ["Date", "X"], rows: [["2026-11-01", "1"]], dateColumn: 0,
    platform: "tiktok", account: "Janet", mappings: [{ column: 1, metric: "impressions" }],
  });
  assert.ok(result.errors.some((error) => error.includes('Unknown metric "impressions"')));
});

test("P14 the preview is the first 20 parsed rows", () => {
  const rows = Array.from({ length: 30 }, (_, index) => ({ value: index }));
  assert.equal(previewRows(rows).length, 20);
  assert.equal(previewRows(rows)[0].value, 0);
  assert.equal(previewRows([{ value: 1 }], 1).length, 1);
});

test("P14 the stored-value diff marks changes and identical values separately", () => {
  const incoming = [
    { metric: "views", periodStart: "2026-11-01", value: 500 },
    { metric: "reach", periodStart: "2026-11-01", value: 300 },
    { metric: "follows", periodStart: "2026-11-01", value: 12 },
  ];
  const stored = [
    { metric: "views", period_start: "2026-11-01", value: 400 },
    { metric: "reach", period_start: "2026-11-01", value: 300 },
  ];
  const diff = diffAgainstStored(incoming, stored);
  assert.equal(diff.needsConfirmation, true);
  assert.equal(diff.changed, 1);
  assert.equal(diff.unchanged, 1);
  assert.deepEqual(diff.conflicts.find((entry) => entry.metric === "views"), {
    metric: "views", periodStart: "2026-11-01", previous: 400, next: 500, same: false,
  });
  // A metric that was never stored is not a conflict.
  assert.equal(diff.conflicts.some((entry) => entry.metric === "follows"), false);
});

test("P14 nothing stored means no confirmation is needed", () => {
  const diff = diffAgainstStored([{ metric: "views", periodStart: "2026-11-01", value: 1 }], []);
  assert.equal(diff.needsConfirmation, false);
  assert.equal(diff.changed, 0);
});

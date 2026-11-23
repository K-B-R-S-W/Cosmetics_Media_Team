/**
 * RUN 11 / F-09: the competitor-report PDF capability is reported honestly.
 *
 * The PDF route shells out to `python -m export.competitor_report_pdf`, so it can only
 * work on the backend host. On Vercel it answers 503 by design — which means the
 * button in the hosted app always fails. This run does NOT build worker-side
 * rendering; it makes the API say whether the capability exists and makes the UI
 * disable the button with honest text instead of offering a failing action.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (relative) => fs.readFileSync(new URL(`../${relative}`, import.meta.url), "utf8");

test("the report API exposes a pdf capability flag", () => {
  const source = read("src/app/api/competitors/reports/[reportId]/route.js");
  assert.match(source, /pdfAvailable/, "the report payload must carry pdfAvailable");
});

test("the capability is false on Vercel and true on the backend host", async () => {
  const { competitorReportPdfAvailable } = await import("../src/lib/competitorReportPdf.js");
  // Behaviour, not source text: the predicate takes an env so it is testable.
  assert.equal(competitorReportPdfAvailable({ VERCEL: "1" }), false);
  assert.equal(competitorReportPdfAvailable({}), true);
  assert.equal(competitorReportPdfAvailable(undefined), true, "local default is available");
  // And the two consumers import it rather than re-implementing the check.
  assert.match(read("src/app/api/competitors/reports/[reportId]/route.js"), /competitorReportPdfAvailable/);
});

test("the pdf route and the capability agree", () => {
  const pdfRoute = read("src/app/api/competitors/reports/[reportId]/pdf/route.js");
  const detail = read("src/app/api/competitors/reports/[reportId]/route.js");
  // Both must consult the same predicate; a route that still hand-rolls the check
  // would drift.
  assert.match(pdfRoute, /competitorReportPdfAvailable/);
  assert.match(detail, /competitorReportPdfAvailable/);
});

test("the report page disables the button instead of offering a failing action", () => {
  const page = read("src/app/competitors/report/[id]/page.jsx");
  assert.match(page, /pdfAvailable/, "the page must read the capability");
  // The honest sentence lives in the shared module the API also uses.
  assert.match(read("src/lib/competitorReportPdf.js"), /not available in the hosted app/i);
  assert.match(page, /PDF export unavailable/);
});

test("the report detail route no longer echoes the PostgREST message", () => {
  const source = read("src/app/api/competitors/reports/[reportId]/route.js");
  assert.doesNotMatch(source, /Failed to load the report: \$\{error\.message\}/);
});

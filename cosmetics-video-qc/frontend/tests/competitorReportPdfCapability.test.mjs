import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  COMPETITOR_PDF_NOT_GENERATED_TEXT,
  COMPETITOR_PDF_STORAGE_UNCONFIGURED_TEXT,
  competitorPdfStatus,
  competitorReportDownloadName,
} from "../src/lib/competitorReportPdf.js";

const read = (relative) => fs.readFileSync(new URL(`../${relative}`, import.meta.url), "utf8");

test("competitorPdfStatus derives availability from pdf_key and storage config without a VERCEL gate", () => {
  assert.deepEqual(
    competitorPdfStatus({ pdfKey: "competitor-reports/abc.pdf", storageConfigured: true }),
    { hasPdf: true, pdfAvailable: true, pdfUnavailableReason: null },
  );
  assert.deepEqual(
    competitorPdfStatus({ pdfKey: null, storageConfigured: true }),
    { hasPdf: false, pdfAvailable: false, pdfUnavailableReason: COMPETITOR_PDF_NOT_GENERATED_TEXT },
  );
  assert.deepEqual(
    competitorPdfStatus({ pdfKey: "competitor-reports/abc.pdf", storageConfigured: false }),
    { hasPdf: true, pdfAvailable: false, pdfUnavailableReason: COMPETITOR_PDF_STORAGE_UNCONFIGURED_TEXT },
  );
  assert.equal(
    competitorReportDownloadName("2026-12-03T10:00:00Z", "12345678-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
    "competitor-report-2026-12-03.pdf",
  );
});

test("report API and PDF route use presigned storage and never mention hosted-app unavailability or Python", () => {
  const detailRoute = read("src/app/api/competitors/reports/[reportId]/route.js");
  const pdfRoute = read("src/app/api/competitors/reports/[reportId]/pdf/route.js");
  assert.match(detailRoute, /competitorPdfStatus/);
  assert.doesNotMatch(detailRoute, /Failed to load the report: \$\{error\.message\}/);
  assert.match(pdfRoute, /buildCompetitorPdfExportTarget/);
  assert.doesNotMatch(pdfRoute, /execFile|child_process|python/i);
  assert.doesNotMatch(read("src/lib/competitorReportPdf.js"), /not available in the hosted app|VERCEL/i);
});

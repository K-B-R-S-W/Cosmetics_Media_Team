import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  COMPETITOR_PDF_NOT_GENERATED_TEXT,
  buildCompetitorPdfExportTarget,
} from "../src/lib/competitorReportPdf.js";
import { PDF_EXPIRED_MESSAGE } from "../src/lib/reportExport.js";

const VALID = "123e4567-e89b-12d3-a456-426614174000";

test("buildCompetitorPdfExportTarget handles 200, 404, 409 none, 409 expired, and 503", async () => {
  const unconfigured = await buildCompetitorPdfExportTarget({
    reportId: VALID,
    storageConfigured: () => false,
    loadReportRow: async () => ({ id: VALID, pdf_key: "competitor-reports/x.pdf" }),
  });
  assert.equal(unconfigured.status, 503);

  const missing = await buildCompetitorPdfExportTarget({
    reportId: VALID,
    storageConfigured: () => true,
    loadReportRow: async () => null,
  });
  assert.equal(missing.status, 404);

  const noPdf = await buildCompetitorPdfExportTarget({
    reportId: VALID,
    storageConfigured: () => true,
    loadReportRow: async () => ({ id: VALID, created_at: "2026-12-03T09:00:00Z", pdf_key: null }),
  });
  assert.equal(noPdf.status, 409);
  assert.equal(noPdf.body.pdfAvailable, false);
  assert.equal(noPdf.body.error, COMPETITOR_PDF_NOT_GENERATED_TEXT);

  const expired = await buildCompetitorPdfExportTarget({
    reportId: VALID,
    storageConfigured: () => true,
    loadReportRow: async () => ({ id: VALID, created_at: "2026-12-03T09:00:00Z", pdf_key: "competitor-reports/x.pdf" }),
    objectExists: async () => false,
  });
  assert.equal(expired.status, 409);
  assert.equal(expired.body.expired, true);
  assert.equal(expired.body.error, PDF_EXPIRED_MESSAGE);

  const ok = await buildCompetitorPdfExportTarget({
    reportId: VALID,
    storageConfigured: () => true,
    loadReportRow: async () => ({ id: VALID, created_at: "2026-12-03T09:00:00Z", pdf_key: "competitor-reports/x.pdf" }),
    objectExists: async () => true,
    presign: async (key, _ttl, opts) => `https://r2.example/${key}?name=${opts.filename}`,
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.pdfAvailable, true);
  assert.equal(ok.body.downloadName, "competitor-report-2026-12-03.pdf");
  assert.match(ok.body.url, /^https:\/\/r2\.example\/competitor-reports\/x\.pdf/);
  assert.equal(typeof ok.body.expiresIn, "number");
});

test("every dynamic id route validates with isUuid", () => {
  const routes = [
    "../src/app/api/competitors/reports/[reportId]/route.js",
    "../src/app/api/competitors/reports/[reportId]/pdf/route.js",
    "../src/app/api/competitors/ads/[id]/route.js",
    "../src/app/api/settings/competitors/[id]/route.js",
    "../src/app/api/competitors/check/[runId]/route.js",
    "../src/lib/checkRunStop.js",
    "../src/app/api/competitors/posts/[postId]/history/route.js",
    "../src/app/api/analyze/[jobId]/report/route.js",
    "../src/app/api/analyze/[jobId]/report/pdf/route.js",
    "../src/app/api/analyze/[jobId]/status/route.js",
  ];
  for (const relative of routes) {
    const source = fs.readFileSync(new URL(relative, import.meta.url), "utf8");
    assert.match(source, /isUuid\(/, `${relative} must validate its id`);
  }
});

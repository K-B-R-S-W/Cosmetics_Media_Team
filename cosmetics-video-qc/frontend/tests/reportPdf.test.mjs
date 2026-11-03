import test from "node:test";
import assert from "node:assert/strict";

import { buildPdfExportTarget, pdfKeyOf } from "../src/lib/reportExport.js";
import { resetS3Client } from "../src/lib/s3Server.js";

const BASE_ENV = {
  S3_ENDPOINT_URL: "https://t3.storage.dev",
  S3_ENDPOINT_URL_S3: "",
  S3_REGION: "auto",
  S3_ACCESS_KEY_ID: "test-access-key",
  S3_SECRET_ACCESS_KEY: "test-secret-key",
  S3_BUCKET: "test-media-bucket",
};

function applyEnv(overrides = {}) {
  for (const [name, value] of Object.entries({ ...BASE_ENV, ...overrides })) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  resetS3Client();
}

test("pdfKeyOf returns the stored key or null", () => {
  assert.equal(pdfKeyOf({ pdf_key: "reports/v1.pdf" }), "reports/v1.pdf");
  assert.equal(pdfKeyOf({ pdf_key: "  reports/v1.pdf  " }), "reports/v1.pdf");
  assert.equal(pdfKeyOf({ pdf_key: "" }), null);
  assert.equal(pdfKeyOf({ pdf_key: null }), null);
  assert.equal(pdfKeyOf(null), null);
});

test("a report with a pdf_key returns a presigned GET URL", async () => {
  applyEnv();
  const presigned = [];

  const { status, body } = await buildPdfExportTarget({
    jobId: "job-1",
    loadReportRow: async () => ({ id: "r1", job_id: "job-1", pdf_key: "reports/video-1.pdf" }),
    presign: async (key, expiresIn) => {
      presigned.push([key, expiresIn]);
      return `https://t3.storage.dev/test-media-bucket/${key}?X-Amz-Signature=abc`;
    },
  });

  assert.equal(status, 200);
  assert.equal(body.pdfAvailable, true);
  assert.equal(body.key, "reports/video-1.pdf");
  assert.equal(body.expiresIn, 900);
  assert.ok(body.url.includes("X-Amz-Signature"));
  assert.deepEqual(presigned, [["reports/video-1.pdf", undefined]]);
});

test("a report without a pdf_key says PDF not generated instead of crashing", async () => {
  applyEnv();
  let presigned = false;

  const { status, body } = await buildPdfExportTarget({
    jobId: "job-2",
    loadReportRow: async () => ({ id: "r2", job_id: "job-2", pdf_key: null }),
    presign: async () => {
      presigned = true;
      return "https://example.invalid";
    },
  });

  assert.equal(status, 409);
  assert.equal(body.pdfAvailable, false);
  assert.equal(body.error, "PDF not generated for this report");
  assert.equal(presigned, false);
});

test("a missing report is a 404 and a missing jobId is a 400", async () => {
  applyEnv();
  const missingReport = await buildPdfExportTarget({
    jobId: "job-3",
    loadReportRow: async () => null,
    presign: async () => "https://example.invalid",
  });
  assert.equal(missingReport.status, 404);

  const missingId = await buildPdfExportTarget({ jobId: "", loadReportRow: async () => null });
  assert.equal(missingId.status, 400);
});

test("unconfigured storage answers 503 without querying", async () => {
  applyEnv({ S3_BUCKET: undefined, S3_ACCESS_KEY_ID: undefined, S3_SECRET_ACCESS_KEY: undefined });
  let queried = false;
  const { status, body } = await buildPdfExportTarget({
    jobId: "job-4",
    loadReportRow: async () => {
      queried = true;
      return { pdf_key: "reports/v4.pdf" };
    },
  });
  assert.equal(status, 503);
  assert.equal(body.error, "Object storage is not configured");
  assert.equal(queried, false);
});

test("a storage signing error does not leak the URL or crash the route", async () => {
  applyEnv();
  const { status, body } = await buildPdfExportTarget({
    jobId: "job-5",
    loadReportRow: async () => ({ pdf_key: "reports/v5.pdf" }),
    presign: async () => {
      throw new Error("signature failed");
    },
  });
  assert.equal(status, 502);
  assert.equal(body.pdfAvailable, false);
  assert.ok(!("url" in body));
});

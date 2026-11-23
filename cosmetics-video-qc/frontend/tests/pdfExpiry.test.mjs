/**
 * RUN 11 / F-04: a PDF key that outlives its object must not offer a dead download.
 *
 * reports/<video_id>.pdf was covered by the bucket's 14-day expiry while
 * reports.pdf_key is written once and never cleared, so every report older than
 * two weeks showed an "Export PDF" button and the browser then got a 403/404 from
 * storage.
 *
 * Two things are pinned here:
 *  1. the presign path HEADs the object first and reports a clear "expired" state
 *     when it is gone;
 *  2. the storage configuration no longer expires the reports/ prefix.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const ENV = {
  S3_ENDPOINT_URL: "https://storage.invalid",
  S3_BUCKET: "audit-bucket",
  S3_ACCESS_KEY_ID: "test-key",
  S3_SECRET_ACCESS_KEY: "test-secret",
};

function withStorageEnv() {
  const saved = {};
  for (const [key, value] of Object.entries(ENV)) {
    saved[key] = process.env[key];
    process.env[key] = value;
  }
  return () => {
    for (const key of Object.keys(ENV)) process.env[key] = saved[key] ?? "";
  };
}

const ROW = {
  pdf_key: "reports/video-1.pdf",
  created_at: "2026-11-01T00:00:00Z",
  filename: "jade_roller.mp4",
};

test("an expired PDF reports a clear state instead of a dead download", async () => {
  const restore = withStorageEnv();
  try {
    const { buildPdfExportTarget } = await import("../src/lib/reportExport.js");
    const result = await buildPdfExportTarget({
      jobId: "11111111-1111-4111-8111-111111111111",
      loadReportRow: async () => ROW,
      // the object is gone
      objectExists: async () => false,
      presign: async () => "https://example.invalid/never-used",
    });

    assert.equal(result.status, 409);
    assert.equal(result.body.pdfAvailable, false);
    assert.equal(result.body.expired, true);
    assert.match(result.body.error, /expired/i);
  } finally {
    restore();
  }
});

test("a present PDF still returns a presigned URL", async () => {
  const restore = withStorageEnv();
  try {
    const { buildPdfExportTarget } = await import("../src/lib/reportExport.js");
    const result = await buildPdfExportTarget({
      jobId: "11111111-1111-4111-8111-111111111111",
      loadReportRow: async () => ROW,
      objectExists: async () => true,
      presign: async () => "https://example.invalid/signed",
    });

    assert.equal(result.status, 200);
    assert.equal(result.body.pdfAvailable, true);
    assert.equal(result.body.url, "https://example.invalid/signed");
  } finally {
    restore();
  }
});

test("a storage error while checking the object is a 502, not a crash", async () => {
  const restore = withStorageEnv();
  try {
    const { buildPdfExportTarget } = await import("../src/lib/reportExport.js");
    const result = await buildPdfExportTarget({
      jobId: "11111111-1111-4111-8111-111111111111",
      loadReportRow: async () => ROW,
      objectExists: async () => {
        throw new Error("SignatureDoesNotMatch");
      },
      presign: async () => "https://example.invalid/signed",
    });

    assert.equal(result.status, 502);
    assert.doesNotMatch(JSON.stringify(result.body), /SignatureDoesNotMatch/);
  } finally {
    restore();
  }
});

test("the reports/ prefix is no longer on the expiring list (backend config)", () => {
  const source = fs.readFileSync(
    new URL("../../backend/storage/s3.py", import.meta.url),
    "utf8",
  );
  const match = source.match(/EXPIRING_PREFIXES\s*=\s*\(([^)]*)\)/);
  assert.ok(match, "EXPIRING_PREFIXES must exist");
  assert.doesNotMatch(match[1], /["']reports\/["']/, "reports/ must not expire: it is the audit trail");
  // uploads/ still expires: a raw video is regenerable, a finished report is not.
  assert.match(match[1], /["']uploads\/["']/);
});

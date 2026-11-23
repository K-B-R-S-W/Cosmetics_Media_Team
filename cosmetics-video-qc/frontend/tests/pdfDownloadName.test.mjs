import test from "node:test";
import assert from "node:assert/strict";

import {
  asciiPdfFilename,
  contentDispositionFor,
  encodeRFC5987,
  pdfDownloadName,
  pdfReportStamp,
  pdfVideoBaseName,
} from "../src/lib/pdfDownloadName.js";
import { presignGet, resetS3Client } from "../src/lib/s3Server.js";

const BASE_ENV = {
  S3_ENDPOINT_URL: "https://t3.storage.dev",
  S3_ENDPOINT_URL_S3: "",
  S3_REGION: "auto",
  S3_ACCESS_KEY_ID: "test-access-key",
  S3_SECRET_ACCESS_KEY: "test-secret-key",
  S3_BUCKET: "test-media-bucket",
};

function applyEnv() {
  for (const [name, value] of Object.entries(BASE_ENV)) process.env[name] = value;
  resetS3Client();
}

test("a normal video name carries the video and the report time", () => {
  assert.equal(
    pdfDownloadName({ filename: "jade_roller.mp4", createdAt: "2026-11-23T03:04:00Z" }),
    "jade_roller_QC-report_2026-11-23_0834.pdf",
  );
});

test("the UUID upload prefix is removed", () => {
  assert.equal(pdfVideoBaseName("08fecbc8-d130-4242-8dd0-17ad4c1cdf0d_jade_roller.mp4"), "jade_roller");
  assert.equal(
    pdfDownloadName({
      filename: "08fecbc8-d130-4242-8dd0-17ad4c1cdf0d_jade_roller.mp4",
      createdAt: "2026-11-23T03:04:00Z",
    }),
    "jade_roller_QC-report_2026-11-23_0834.pdf",
  );
});

test("spaces and brackets survive in the UTF-8 name and flatten in ASCII", () => {
  const name = pdfDownloadName({
    filename: "My Trip (final) [v2].mov",
    createdAt: "2026-11-23T03:04:00Z",
  });
  assert.equal(name, "My Trip (final) [v2]_QC-report_2026-11-23_0834.pdf");

  const header = contentDispositionFor(name);
  const ascii = header.match(/filename="([^"]*)"/)[1];
  assert.equal(ascii.includes("("), false);
  assert.equal(ascii.includes("["), false);
  assert.equal(ascii.length <= 80, true);
  assert.ok(header.includes("filename*=UTF-8''My%20Trip%20%28final%29%20%5Bv2%5D_QC-report_"));
});

test("a Sinhala name keeps the real name and uses an ASCII fallback", () => {
  const name = pdfDownloadName({
    filename: "ජේඩ් රෝලර්.mp4",
    createdAt: "2026-11-23T03:04:00Z",
  });
  assert.ok(name.startsWith("ජේඩ් රෝලර්_QC-report_"));
  assert.ok(name.endsWith(".pdf"));

  const header = contentDispositionFor(name);
  const ascii = header.match(/filename="([^"]*)"/)[1];
  assert.match(ascii, /^[A-Za-z0-9._ -]+$/);
  assert.ok(!ascii.includes("ජ"));
  assert.ok(header.includes("filename*=UTF-8''%E0%B6%A2"));
});

test("quotes and CRLF cannot break out of the header", () => {
  const name = pdfDownloadName({
    filename: 'bad"name;\r\nX-Injected: 1.mp4',
    createdAt: "2026-11-23T03:04:00Z",
  });
  const header = contentDispositionFor(name);

  assert.equal(header.includes("\r"), false);
  assert.equal(header.includes("\n"), false);
  assert.equal((header.match(/;/g) || []).length, 2);
  const ascii = header.match(/filename="([^"]*)"/)[1];
  assert.equal(ascii.includes('"'), false);
  assert.equal(ascii.includes("/"), false);
  assert.equal(ascii.includes(";"), false);
  assert.ok(header.includes("%22"));
  assert.ok(header.includes("%3B"));
  assert.ok(header.includes("X-Injected%3A"));
});

test("a 200-character name is capped at 80 ASCII characters", () => {
  const name = pdfDownloadName({
    filename: `${"a".repeat(180)}.mp4`,
    createdAt: "2026-11-23T03:04:00Z",
  });
  const ascii = asciiPdfFilename(name);
  assert.ok(ascii.length <= 80);
  assert.ok(ascii.endsWith(".pdf"));
  assert.match(ascii, /^[A-Za-z0-9._ -]+$/);
  assert.ok(contentDispositionFor(name).includes("filename*="));
});

test("a missing video name falls back without a UUID", () => {
  assert.equal(
    pdfDownloadName({ filename: "", createdAt: "2026-11-23T03:04:00Z" }),
    "video-qc-report_2026-11-23_0834.pdf",
  );
  assert.equal(
    pdfDownloadName({ createdAt: "2026-11-23T03:04:00Z" }),
    "video-qc-report_2026-11-23_0834.pdf",
  );
  assert.ok(
    !pdfDownloadName({ filename: null, createdAt: "2026-11-23T03:04:00Z" })
      .includes("08fecbc8-d130-4242-8dd0-17ad4c1cdf0d"),
  );
});

test("Asia/Colombo conversion works across midnight UTC", () => {
  assert.equal(pdfReportStamp("2026-11-22T18:34:00Z"), "2026-11-23_0004");
  assert.equal(pdfReportStamp("2026-11-23T18:34:00Z"), "2026-11-24_0004");
  assert.equal(
    pdfDownloadName({ filename: "jade_roller.mp4", createdAt: "2026-11-22T18:34:00Z" }),
    "jade_roller_QC-report_2026-11-23_0004.pdf",
  );
});

test("RFC 5987 encoding covers the characters encodeURIComponent leaves", () => {
  assert.equal(encodeRFC5987("a b(c)*!'"), "a%20b%28c%29%2A%21%27");
});

test("the presigned URL query carries response-content-disposition", async () => {
  applyEnv();
  const url = await presignGet("reports/v1.pdf", 900, {
    filename: "jade_roller_QC-report_2026-11-23_0834.pdf",
  });
  const params = new URL(url).searchParams;

  assert.equal(params.get("response-content-type"), "application/pdf");
  const disposition = params.get("response-content-disposition");
  assert.ok(disposition);
  assert.match(disposition, /^inline; filename="jade_roller_QC-report_2026-11-23_0834\.pdf"/);
  assert.ok(disposition.includes("filename*=UTF-8''jade_roller_QC-report_2026-11-23_0834.pdf"));
});

test("presignGet without a filename is unchanged", async () => {
  applyEnv();
  const url = await presignGet("reports/v1.pdf");
  const params = new URL(url).searchParams;

  assert.equal(params.get("response-content-disposition"), null);
  assert.equal(params.get("response-content-type"), null);
  assert.equal(params.get("X-Amz-Expires"), "900");
  assert.ok(url.includes("/test-media-bucket/reports/v1.pdf"));
});

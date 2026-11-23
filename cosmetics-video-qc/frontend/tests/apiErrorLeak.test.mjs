import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

/**
 * R2-4 guard: an API JSON body must never echo a caught error's `.message`.
 * Deliberate 4xx text written by us is allowed; upstream/exception text is not.
 *
 * Allowlisted files must be added here WITH a comment explaining why the text
 * is safe (for example a fixed message that happens to live in a `.message`
 * property of a validation object, not in a caught error).
 */
const ALLOWLIST = new Map([
  // `invalid.message` is our own validation text (name/field/platform included),
  // not a caught error: the route has already rejected the request with 400.
  ["src/app/api/settings/competitors/route.js", "validation summary"],
  // RUN 11 / F-24: readUpload() throws its own sentences ("The file is larger than
  // 10 MB") with a 4xx status. The catch surfaces error.message ONLY for 4xx; every
  // 5xx goes through internalError, which is what the R2-6 test pins.
  ["src/app/api/competitors/kpi/import/route.js", "caller-facing 4xx upload validation"],
]);

function collectRouteFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const url = new URL(`${entry.name}${entry.isDirectory() ? "/" : ""}`, dir);
    if (entry.isDirectory()) collectRouteFiles(url, out);
    else if (entry.name === "route.js") out.push(url);
  }
  return out;
}

const LEAK_PATTERNS = [
  /error:\s*[A-Za-z_$][\w$]*\.message\b/,
  /error:\s*`[^`]*\$\{[^}]*\.message\b[^`]*`/,
  /error:\s*`[^`]*\$\{[^}]*\?[^}]*\.message\b[^`]*`/,
  // Any interpolated identifier that looks like an error object, even without
  // `.message` (for example `${loaded.error}` or `${countResult.error}`).
  /error:\s*`[^`]*\$\{[^}]*(?:err|error)[^}]*\}[^`]*`/i,
  /error:\s*String\([^)]*(?:err|error)[^)]*\)/i,
];

test("R2-4 API responses never echo a caught error message", () => {
  const root = new URL("../src/app/api/", import.meta.url);
  const violations = [];
  for (const file of collectRouteFiles(root)) {
    const relative = new URL(file).pathname.split("/frontend/")[1] || file.pathname;
    if (ALLOWLIST.has(relative)) continue;
    const source = fs.readFileSync(file, "utf8");
    source.split(/\r?\n/).forEach((line, index) => {
      if (LEAK_PATTERNS.some((pattern) => pattern.test(line))) {
        violations.push(`${relative}:${index + 1}: ${line.trim()}`);
      }
    });
  }
  assert.deepEqual(violations, []);
});

/**
 * RUN 11 / F-03: the same rule for the handler logic the routes delegate to.
 *
 * A route can be clean itself and still leak, because the body is built in a lib
 * module (reportExport.js returned `Failed to query the report: ${err.message}`
 * and `Storage error: ${err.message}`, which is raw PostgREST/S3 text).
 */
const LIB_HANDLERS = [
  // Handler modules whose return value is used as an HTTP body.
  "src/lib/reportExport.js",
  "src/lib/stopScan.js",
  "src/lib/s3Server.js",
  "src/lib/competitorStore.js",
  "src/lib/duplicateJob.js",
  "src/lib/backendLauncher.js",
];

test("F-03 handler libraries never put a caught error message in a response body", () => {
  const violations = [];
  for (const relative of LIB_HANDLERS) {
    const file = new URL(`../${relative}`, import.meta.url);
    const source = fs.readFileSync(file, "utf8");
    source.split(/\r?\n/).forEach((line, index) => {
      if (LEAK_PATTERNS.some((pattern) => pattern.test(line))) {
        violations.push(`${relative}:${index + 1}: ${line.trim()}`);
      }
    });
  }
  assert.deepEqual(violations, []);
});

test("F-03 the PDF export target never echoes PostgREST or storage text", async () => {
  // Behavioural check: the two failure branches must return a fixed sentence.
  // isStorageConfigured() is checked before the lookup, so the storage env has to
  // look configured for the query branch to be reachable.
  const saved = {
    endpoint: process.env.S3_ENDPOINT_URL,
    bucket: process.env.S3_BUCKET,
    key: process.env.S3_ACCESS_KEY_ID,
    secret: process.env.S3_SECRET_ACCESS_KEY,
  };
  process.env.S3_ENDPOINT_URL = "https://storage.invalid";
  process.env.S3_BUCKET = "audit-bucket";
  process.env.S3_ACCESS_KEY_ID = "test-key";
  process.env.S3_SECRET_ACCESS_KEY = "test-secret";

  try {
    const { buildPdfExportTarget } = await import("../src/lib/reportExport.js");

    const queryFailure = await buildPdfExportTarget({
      jobId: "11111111-1111-4111-8111-111111111111",
      loadReportRow: async () => {
        throw new Error('relation "reports" does not exist');
      },
      presign: async () => "https://example.invalid/x",
    });

    assert.equal(queryFailure.status, 500);
    assert.doesNotMatch(JSON.stringify(queryFailure.body), /relation "reports"/);
    assert.doesNotMatch(JSON.stringify(queryFailure.body), /does not exist/i);
    assert.match(queryFailure.body.error, /could not|unavailable|failed/i);
    assert.ok(queryFailure.body.requestId, "the operator needs a request id to quote");
  } finally {
    process.env.S3_ENDPOINT_URL = saved.endpoint ?? "";
    process.env.S3_BUCKET = saved.bucket ?? "";
    process.env.S3_ACCESS_KEY_ID = saved.key ?? "";
    process.env.S3_SECRET_ACCESS_KEY = saved.secret ?? "";
  }
});

test("F-03 a storage failure returns a fixed sentence, not the provider text", async () => {
  const saved = {
    endpoint: process.env.S3_ENDPOINT_URL,
    bucket: process.env.S3_BUCKET,
    key: process.env.S3_ACCESS_KEY_ID,
    secret: process.env.S3_SECRET_ACCESS_KEY,
  };
  process.env.S3_ENDPOINT_URL = "https://storage.invalid";
  process.env.S3_BUCKET = "audit-bucket";
  process.env.S3_ACCESS_KEY_ID = "test-key";
  process.env.S3_SECRET_ACCESS_KEY = "test-secret";

  try {
    const { buildPdfExportTarget } = await import("../src/lib/reportExport.js");

    const storageFailure = await buildPdfExportTarget({
      jobId: "11111111-1111-4111-8111-111111111111",
      loadReportRow: async () => ({
        pdf_key: "reports/video.pdf",
        created_at: "2026-11-23T00:00:00Z",
        filename: "clip.mp4",
      }),
      presign: async () => {
        throw new Error("SignatureDoesNotMatch: credential scope is wrong");
      },
    });

    assert.equal(storageFailure.status, 502);
    assert.equal(storageFailure.body.pdfAvailable, false);
    assert.doesNotMatch(JSON.stringify(storageFailure.body), /SignatureDoesNotMatch/i);
    assert.doesNotMatch(JSON.stringify(storageFailure.body), /credential scope/i);
    assert.match(storageFailure.body.error, /unavailable|could not|try again/i);
  } finally {
    process.env.S3_ENDPOINT_URL = saved.endpoint ?? "";
    process.env.S3_BUCKET = saved.bucket ?? "";
    process.env.S3_ACCESS_KEY_ID = saved.key ?? "";
    process.env.S3_SECRET_ACCESS_KEY = saved.secret ?? "";
  }
});


/**
 * RUN 11 / F-13: the upload hint shows the limit the server enforces.
 *
 * The Analyzer said "up to 200MB" while src/lib/s3Server.js enforces MAX_UPLOAD_MB
 * (default 300) and /api/analyze/upload-url returns maxUploadMb. The copy now reads
 * that value, with 300 as the matching pre-response default.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const analyzer = fs.readFileSync(
  new URL("../src/app/analyzer/page.jsx", import.meta.url),
  "utf8",
);
const s3 = fs.readFileSync(new URL("../src/lib/s3Server.js", import.meta.url), "utf8");
const envExample = fs.readFileSync(new URL("../.env.example", import.meta.url), "utf8");

test("the analyzer no longer hard-codes 200MB", () => {
  assert.doesNotMatch(analyzer, /200MB/, "a stale literal must not survive");
});

test("the analyzer renders the server's maxUploadMb", () => {
  assert.match(analyzer, /maxUploadMb/, "the hint must use the server value");
  assert.match(analyzer, /urlData\.maxUploadMb/, "the value comes from upload-url");
});

test("the pre-response default matches the server default", () => {
  const serverDefault = s3.match(/DEFAULT_MAX_UPLOAD_MB\s*=\s*(\d+)/);
  assert.ok(serverDefault, "s3Server must define DEFAULT_MAX_UPLOAD_MB");
  assert.equal(Number(serverDefault[1]), 300);
  assert.match(analyzer, /useState\(300\)/, "the UI default must be the same 300");
});

test("upload-url actually returns the limit it enforces", () => {
  // The response shape is asserted in uploadUrl.test.mjs; here we only pin that the
  // handler exposes maxUploadMb at all.
  assert.match(s3, /maxUploadMb: maxUploadMb\(\)/);
});

test("MAX_UPLOAD_MB is documented in frontend/.env.example", () => {
  assert.match(envExample, /^MAX_UPLOAD_MB=300$/m);
});

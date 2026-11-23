/**
 * RUN 11 / F-24: one upload path, and no request body buffered before its limit.
 *
 * Two problems:
 *  1. the Analyzer used the presigned-PUT flow only for files over 4 MB and fell
 *     back to a multipart POST for smaller ones, so the server buffered the whole
 *     video in memory BEFORE validating its size. Every UI path now uses the
 *     presigned PUT, and the multipart branch is gone.
 *  2. /api/competitors/kpi/import read the whole formData() before checking
 *     file.size. It now refuses an oversized body from Content-Length first.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const read = (relative) => fs.readFileSync(new URL(`../${relative}`, import.meta.url), "utf8");

test("the analyze route has no multipart upload branch", () => {
  const source = read("src/app/api/analyze/route.js");
  assert.doesNotMatch(source, /request\.formData\(\)/, "the multipart branch must be gone");
  assert.doesNotMatch(source, /formData\.get\("file"\)/);
});

test("the analyze route still validates the JSON upload request", () => {
  const source = read("src/app/api/analyze/route.js");
  // The guards that must survive the removal.
  assert.match(source, /validateUploadRequest/);
  assert.match(source, /storagePath must start with uploads\//);
  assert.match(source, /normalizePlatforms/);
});

test("the analyzer always uploads through the presigned URL", () => {
  const source = read("src/app/analyzer/page.jsx");
  assert.doesNotMatch(source, /new FormData\(\)/, "no multipart fallback may remain");
  assert.match(source, /api\/analyze\/upload-url/, "the presigned target is still requested");
  // The old 4 MB branch decision must be gone, otherwise small files skip the PUT.
  assert.doesNotMatch(source, /selectedFile\.size > 4 \* 1024 \* 1024/);
});

test("the analyzer sends fileSize so the server can enforce the limit", () => {
  const source = read("src/app/analyzer/page.jsx");
  assert.match(source, /fileSize:\s*selectedFile\.size/);
});

test("kpi import rejects an oversized body from Content-Length before formData()", () => {
  // The comment above formData() mentions the call too, so compare against the actual
  // invocation inside readUpload() rather than the first textual occurrence.
  const source = read("src/app/api/competitors/kpi/import/route.js");
  const readUploadStart = source.indexOf("async function readUpload");
  assert.ok(readUploadStart > 0, "readUpload must exist");
  const body = source.slice(readUploadStart);
  const contentLengthIndex = body.indexOf('headers.get("content-length")');
  const formDataIndex = body.indexOf("await request.formData()");
  assert.ok(contentLengthIndex > 0, "the route must read content-length");
  assert.ok(formDataIndex > 0, "the route still parses the form");
  assert.ok(
    contentLengthIndex < formDataIndex,
    "the size check must run BEFORE formData() buffers the body",
  );
});

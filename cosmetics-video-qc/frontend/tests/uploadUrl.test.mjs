import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { createUploadTarget, resetS3Client } from "../src/lib/s3Server.js";

const BASE_ENV = {
  S3_ENDPOINT_URL: "https://t3.storage.dev",
  S3_ENDPOINT_URL_S3: "",
  S3_REGION: "auto",
  S3_ACCESS_KEY_ID: "test-access-key",
  S3_SECRET_ACCESS_KEY: "test-secret-key",
  S3_BUCKET: "test-media-bucket",
  MAX_UPLOAD_MB: "300",
};

function applyEnv(overrides = {}) {
  for (const [name, value] of Object.entries({ ...BASE_ENV, ...overrides })) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  resetS3Client();
}

function post(body) {
  return createUploadTarget(body);
}

test("presigns a PUT URL on the configured endpoint and bucket", async () => {
  applyEnv();

  const { status, body } = await post({
    filename: "my clip.mp4",
    contentType: "video/mp4",
    fileSize: 5 * 1024 * 1024,
  });
  assert.equal(status, 200);

  const url = new URL(body.uploadUrl);
  assert.equal(url.host, "t3.storage.dev", "host must come from S3_ENDPOINT_URL");
  assert.ok(url.pathname.includes("/test-media-bucket/"), "path must carry the bucket");
  assert.ok(url.pathname.includes(body.path), "path must carry the object key");
  assert.equal(url.searchParams.get("X-Amz-Expires"), "900");
  assert.ok(url.searchParams.get("X-Amz-Signature"));

  assert.equal(body.path, `uploads/${body.videoId}/my_clip.mp4`);
  assert.ok(body.jobId);
  assert.equal(body.filename, "my clip.mp4");
  assert.equal(body.contentType, "video/mp4");
  assert.equal(body.expiresIn, 900);
  assert.equal(body.maxUploadMb, 300);
});

test("accepts the other allowlisted video types", async () => {
  applyEnv();
  for (const contentType of ["video/quicktime", "video/webm"]) {
    const { status, body } = await post({ filename: "clip.mov", contentType, fileSize: 1024 });
    assert.equal(status, 200);
    assert.equal(body.contentType, contentType);
  }
});

test("requires a positive fileSize before presigning", async () => {
  applyEnv();
  for (const fileSize of [undefined, null, "", 0, -1, "abc"]) {
    const { status, body } = await post({ filename: "clip.mp4", contentType: "video/mp4", fileSize });
    assert.equal(status, 400, `fileSize=${JSON.stringify(fileSize)}`);
    assert.match(body.error, /fileSize/i);
  }
});

test("rejects a file over MAX_UPLOAD_MB", async () => {
  applyEnv();

  const { status, body } = await post({
    filename: "huge.mp4",
    contentType: "video/mp4",
    fileSize: 400 * 1024 * 1024,
  });
  assert.equal(status, 400);
  assert.match(body.error, /300 MB/);
});

test("honours a custom MAX_UPLOAD_MB", async () => {
  applyEnv({ MAX_UPLOAD_MB: "10" });

  const { status } = await post({ filename: "clip.mp4", contentType: "video/mp4", fileSize: 11 * 1024 * 1024 });
  assert.equal(status, 400);
});

test("rejects a non-video content type", async () => {
  applyEnv();

  const { status, body } = await post({ filename: "notes.txt", contentType: "text/plain", fileSize: 100 });
  assert.equal(status, 400);
  assert.match(body.error, /Unsupported video type/);
});

test("returns 503 when the storage env vars are missing", async () => {
  applyEnv({ S3_ENDPOINT_URL: "", S3_ENDPOINT_URL_S3: "", S3_BUCKET: "" });

  const { status, body } = await post({ filename: "clip.mp4", contentType: "video/mp4", fileSize: 1024 });
  assert.equal(status, 503);
  assert.match(body.error, /not configured/);
});

test("the route stays a thin adapter over the tested handler logic", () => {
  const route = fs.readFileSync(
    new URL("../src/app/api/analyze/upload-url/route.js", import.meta.url),
    "utf8",
  );
  assert.match(route, /createUploadTarget/);
  assert.doesNotMatch(route, /supabase\.storage|createSignedUploadUrl/);
  assert.doesNotMatch(route, /signedUrl|\btoken\b/);
});

test("no Supabase Storage usage is left in the analyzer upload path", () => {
  for (const relative of [
    "../src/app/api/analyze/route.js",
    "../src/app/analyzer/page.jsx",
  ]) {
    const source = fs.readFileSync(new URL(relative, import.meta.url), "utf8");
    assert.doesNotMatch(source, /supabase\.storage|\.storage\.from_|uploadToSignedUrl/);
  }
});


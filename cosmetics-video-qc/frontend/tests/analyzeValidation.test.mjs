import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
process.env.ON_DEMAND_WAKE = "off";
delete process.env.VERCEL;
delete process.env.S3_ENDPOINT_URL;
delete process.env.S3_ENDPOINT_URL_S3;
delete process.env.S3_BUCKET;

const { POST } = await import("../src/app/api/analyze/route.js");

const VIDEO_ID = "11111111-1111-4111-8111-111111111111";
const JOB_ID = "22222222-2222-4222-8222-222222222222";
const STORAGE_PATH = `uploads/${VIDEO_ID}/clip.mp4`;

let existingVideos;
let writes;
let failFetch;

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function installPostgrest() {
  existingVideos = [];
  writes = [];
  failFetch = false;
  globalThis.fetch = async (input, init = {}) => {
    if (failFetch) throw new Error("connection refused: secret database detail");
    const url = new URL(String(typeof input === "string" ? input : input.url));
    const method = (init.method || "GET").toUpperCase();
    if (method === "GET" && url.pathname.endsWith("/rest/v1/videos")) {
      return json(existingVideos);
    }
    if (method === "POST" || method === "PATCH") {
      writes.push({
        table: url.pathname.split("/").pop(),
        body: init.body ? JSON.parse(init.body) : null,
        method,
      });
      return json([], 201);
    }
    return json([]);
  };
}

function analyzeJson(body) {
  return POST(new Request("http://localhost/api/analyze", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }));
}

beforeEach(() => {
  installPostgrest();
});

test("analyze rejects malformed ids, paths, platforms and sizes", async () => {
  const invalidBodies = [
    { storagePath: STORAGE_PATH, videoId: "not-a-uuid" },
    { storagePath: STORAGE_PATH, jobId: "../../etc/passwd" },
    { storagePath: `uploads/${VIDEO_ID}/../other/clip.mp4`, videoId: VIDEO_ID },
    { storagePath: "uploads/another-id/clip.mp4", videoId: VIDEO_ID },
    { storagePath: STORAGE_PATH, videoId: VIDEO_ID, platforms: ["tiktok", "snapchat"] },
    { storagePath: STORAGE_PATH, videoId: VIDEO_ID, platforms: "tiktok,unknown" },
    { storagePath: STORAGE_PATH, videoId: VIDEO_ID, fileSize: -1 },
    { storagePath: STORAGE_PATH, videoId: VIDEO_ID, fileSize: 1.5 },
    { storagePath: STORAGE_PATH, videoId: VIDEO_ID, fileSize: "1000" },
  ];
  for (const body of invalidBodies) {
    const response = await analyzeJson(body);
    assert.equal(response.status, 400, JSON.stringify(body));
  }
  assert.equal(writes.length, 0, "no database write happens for an invalid body");
});

test("analyze rejects an existing videoId with a different storage path", async () => {
  existingVideos = [{
    id: VIDEO_ID,
    file_path: "uploads/somewhere-else/clip.mp4",
    storage_path: "uploads/somewhere-else/clip.mp4",
  }];
  const response = await analyzeJson({
    videoId: VIDEO_ID,
    jobId: JOB_ID,
    storagePath: STORAGE_PATH,
    fileSize: 1024,
  });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /different upload|different storage/i);
});

test("a valid JSON request still queues the job", async () => {
  const response = await analyzeJson({
    videoId: VIDEO_ID,
    jobId: JOB_ID,
    storagePath: STORAGE_PATH,
    fileSize: 1024,
    platforms: ["tiktok", "youtube"],
  });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.deepEqual(payload.platforms, ["tiktok", "youtube"]);
  assert.ok(writes.some((write) => write.table === "videos"));
  assert.ok(writes.some((write) => write.table === "analysis_jobs"));
});

test("a 500 never echoes the server error message", async () => {
  failFetch = true;
  const response = await analyzeJson({
    videoId: VIDEO_ID,
    jobId: JOB_ID,
    storagePath: STORAGE_PATH,
    fileSize: 1024,
  });
  assert.equal(response.status, 500);
  const payload = await response.json();
  assert.equal(payload.error, "Internal server error");
  assert.equal(typeof payload.requestId, "string");
  assert.doesNotMatch(JSON.stringify(payload), /secret database detail|connection refused/);
});

test("RUN 11 / F-24: a multipart body is refused instead of being buffered", async () => {
  // The branch that used to accept a raw file here buffered the whole video before
  // validateUploadRequest() could reject it. Every UI path now uses the presigned PUT,
  // so this route answers 415 and never reads the body.
  process.env.MAX_UPLOAD_MB = "1";
  const textFile = new File([Buffer.from("not a video")], "notes.txt", { type: "text/plain" });
  const badType = new FormData();
  badType.append("file", textFile);
  const typeResponse = await POST(new Request("http://localhost/api/analyze", {
    method: "POST",
    body: badType,
  }));
  assert.equal(typeResponse.status, 415);
  assert.match((await typeResponse.json()).error, /upload-url/i);

  const bigFile = new File([Buffer.alloc(1024 * 1024 + 1)], "big.mp4", { type: "video/mp4" });
  const tooBig = new FormData();
  tooBig.append("file", bigFile);
  const sizeResponse = await POST(new Request("http://localhost/api/analyze", {
    method: "POST",
    body: tooBig,
  }));
  assert.equal(sizeResponse.status, 415);

  assert.equal(writes.length, 0, "storage and database are never reached");
});

test("RUN 11 / F-24: the declared size is still bounded on the JSON register call", async () => {
  // The limit is enforced at presign time; verifyUploadedObject() repeats it against
  // the stored object. A hand-crafted request must still not be able to declare a
  // negative or fractional size.
  for (const fileSize of [-1, 1.5, "1000"]) {
    const response = await analyzeJson({
      videoId: VIDEO_ID,
      jobId: JOB_ID,
      storagePath: STORAGE_PATH,
      fileSize,
    });
    assert.equal(response.status, 400, `fileSize=${JSON.stringify(fileSize)}`);
  }
  assert.equal(writes.length, 0, "no job is queued for an invalid size");
});

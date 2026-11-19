import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);

const VALID = "123e4567-e89b-12d3-a456-426614174000";
// The route calls os.tmpdir() at request time. Give the test its own writable
// sandbox and point the temp env at a directory inside it, so the decoy lives
// outside the temp dir on Linux (where os.tmpdir() is /tmp and its parent is
// "/") as well as on Windows.
const ROOT = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "r2-pdf-test-"));
const TMP = path.join(ROOT, "tmp");
fs.mkdirSync(TMP);
process.env.TMPDIR = TMP;
process.env.TEMP = TMP;
process.env.TMP = TMP;
const DECOY = path.join(ROOT, `r2-pdf-decoy-${Date.now()}.pdf`);
const TRAVERSAL = `x/../../${path.basename(DECOY, ".pdf")}`;

let mode = "success";
let execCalls = [];

const fakeExecFile = (file, args, options, callback) => {
  execCalls.push({ file, args, options });
  const out = args[args.indexOf("--out") + 1];
  if (mode === "fail") {
    const error = new Error("renderer exploded");
    error.stderr = "secret renderer stderr";
    callback(error, { stdout: "", stderr: error.stderr });
    return;
  }
  fs.writeFileSync(out, "%PDF-1.4 fake", "utf8");
  callback(null, { stdout: "", stderr: "" });
};

globalThis.__testExecFile = fakeExecFile;
delete process.env.VERCEL;

const { GET } = await import("../src/app/api/competitors/reports/[reportId]/pdf/route.js");

function request(reportId) {
  return GET(new Request("http://localhost/api/competitors/reports/x/pdf"), {
    params: Promise.resolve({ reportId }),
  });
}

function tempEntries() {
  return fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith("competitor-report-"));
}

before(() => {
  fs.writeFileSync(DECOY, "%PDF-1.4 decoy", "utf8");
});

after(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
});

beforeEach(() => {
  execCalls = [];
  mode = "success";
});

test("R2-2 traversal and option-looking ids are rejected before exec", async () => {
  for (const reportId of ["..%2F..%2Fx", "../../x", "a/../../../home/x", "--out", TRAVERSAL]) {
    const response = await request(reportId);
    assert.equal(response.status, 400, reportId);
  }
  assert.equal(execCalls.length, 0, "Python must never see an invalid id");
  assert.ok(fs.existsSync(DECOY), "a decoy outside the temp dir must survive");
});

test("R2-2 a failed render returns a generic 500 and deletes only its own temp dir", async () => {
  mode = "fail";
  const before = new Set(tempEntries());
  const response = await request(VALID);
  assert.equal(response.status, 500);
  const payload = await response.json();
  assert.equal(payload.error, "Internal server error");
  assert.equal(typeof payload.requestId, "string");
  assert.doesNotMatch(JSON.stringify(payload), /renderer|secret/i);
  assert.ok(fs.existsSync(DECOY), "the traversal decoy is never touched");
  const leaked = tempEntries().filter((name) => !before.has(name));
  assert.deepEqual(leaked, [], "the request removes its own temp directory");
});

test("R2-2 a successful render removes the generated temp file", async () => {
  const before = new Set(tempEntries());
  const response = await request(VALID);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/pdf");
  assert.equal(response.headers.get("cache-control"), "no-store");
  const buffer = Buffer.from(await response.arrayBuffer());
  assert.ok(buffer.subarray(0, 4).equals(Buffer.from("%PDF")));
  const leaked = tempEntries().filter((name) => !before.has(name));
  assert.deepEqual(leaked, []);
});

test("R2-2 every dynamic id route validates with isUuid", () => {
  const routes = [
    "../src/app/api/competitors/reports/[reportId]/route.js",
    "../src/app/api/competitors/ads/[id]/route.js",
    "../src/app/api/settings/competitors/[id]/route.js",
    "../src/app/api/competitors/check/[runId]/route.js",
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

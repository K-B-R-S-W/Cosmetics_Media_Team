import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);
process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
process.env.ON_DEMAND_WAKE = "off";
for (const name of ["VERCEL", "S3_ENDPOINT_URL", "S3_ENDPOINT_URL_S3", "S3_BUCKET"]) delete process.env[name];

const { collapseToLatest, groupVersions, withLatestVersions, canRecheck, IDENTICAL_FILE_MESSAGE } =
  await import("../src/lib/videoVersions.js");
const { mapHistoryRow } = await import("../src/lib/historyList.js");
const { mapRecheck } = await import("../src/lib/reportMapping.js");
const { setServerSupabase } = await import("../src/lib/supabaseServer.js");
const { POST } = await import("../src/app/api/analyze/route.js");
const recheckRoute = await import("../src/app/api/analyze/[jobId]/recheck/route.js");

const uuid = (n) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;
const [V1, V2, NEW, OTHER] = [1, 2, 3, 4].map(uuid);
const [J1, J2, JNEW, JOTHER] = [5, 6, 7, 8].map(uuid);
const SHA = "a".repeat(64);

let db;
let failing;

// A small in-memory PostgREST: only the filters the code under test uses.
function client() {
  return {
    from(table) {
      let rows = db[table] || [];
      let single = false;
      const query = {
        select: () => query,
        eq: (key, value) => { rows = rows.filter((row) => row[key] === value); return query; },
        in: (key, values) => { rows = rows.filter((row) => values.includes(row[key])); return query; },
        or: (text) => {
          const parts = text.split(",").map((part) => part.split(".eq."));
          rows = rows.filter((row) => parts.some(([key, value]) => row[key] === value));
          return query;
        },
        order: () => query,
        limit: (count) => { rows = rows.slice(0, count); return query; },
        maybeSingle: () => { single = true; return query; },
        single: () => { single = true; return query; },
        upsert: (row) => { db[table].push(row); rows = [row]; return query; },
        insert: (row) => { db[table].push(row); rows = [row]; return query; },
        then: (done, fail) => Promise.resolve(failing.includes(table)
          ? { data: null, error: { code: "42703", message: "column does not exist" } }
          : { data: single ? rows[0] || null : rows, error: null }).then(done, fail),
      };
      return query;
    },
  };
}

const report = (id, job_id, video_id, created_at, verdict = "NEEDS_FIXES") => ({
  id, job_id, video_id, created_at, verdict, status: "completed", must_fix_count: 1, recommended_count: 0,
});

beforeEach(() => {
  failing = [];
  db = {
    videos: [
      { id: V1, root_video_id: null, filename: "clip.mp4", file_size_bytes: 100 },
      { id: OTHER, root_video_id: null, filename: "other.mp4", file_size_bytes: 100 },
    ],
    analysis_jobs: [
      { id: J1, video_id: V1, status: "completed", options: { optional_checks: ["duration_limit"] } },
      { id: JOTHER, video_id: OTHER, status: "completed", options: null },
    ],
    reports: [report("r1", J1, V1, "2026-12-01"), report("r9", JOTHER, OTHER, "2026-12-02")],
    content_features: [{ post_id: V1, post_type: "analyzed_video", content_sha256: SHA }],
  };
  setServerSupabase(client());
});

function addV2(verdict = "NEEDS_FIXES") {
  db.videos.push({ id: V2, root_video_id: V1, filename: "clip-fixed.mp4", file_size_bytes: 200 });
  db.analysis_jobs.push({ id: J2, video_id: V2, status: "completed", options: { optional_checks: [] } });
  db.reports.push(report("r2", J2, V2, "2026-12-03", verdict));
}

const submit = (extra = {}) => POST(new Request("http://localhost/api/analyze", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    videoId: NEW, jobId: JNEW, storagePath: `uploads/${NEW}/fixed.mp4`, filename: "fixed.mp4", fileSize: 300, ...extra,
  }),
}));
const info = async (jobId) => {
  const response = await recheckRoute.GET(new Request("http://localhost/x"), { params: Promise.resolve({ jobId }) });
  return { status: response.status, body: await response.json() };
};
const created = () => ({
  video: db.videos.find((row) => row.id === NEW), job: db.analysis_jobs.find((row) => row.id === JNEW),
});

test("history shows one row per video, with the original name and the version", async () => {
  addV2();
  const rows = [...db.reports].reverse().map((row) => ({ ...row, videos: { filename: "clip-fixed.mp4" } }));
  const latest = await withLatestVersions(client(), rows);
  assert.deepEqual(latest.map((row) => row.id), ["r2", "r9"]);
  const mapped = mapHistoryRow(latest[0]);
  assert.equal(mapped.filename, "clip.mp4");
  assert.equal(mapped.version, 2);
  assert.equal(mapHistoryRow(latest[1]).version, 1);
});

test("an older version is hidden even when the newest one is on another page", async () => {
  addV2();
  assert.deepEqual(await withLatestVersions(client(), [db.reports[0]]), []);
});

test("videos without a fixed version are returned untouched, even two runs of one upload", async () => {
  db.reports.push(report("r1b", J1, V1, "2026-12-05"));
  const rows = [...db.reports];
  assert.deepEqual(await withLatestVersions(client(), rows), rows);
});

test("a missing database column leaves the history exactly as it was", async () => {
  failing = ["videos"];
  const rows = [...db.reports];
  assert.equal(await withLatestVersions(client(), rows), rows);
});

test("one analysis run counts as one version", () => {
  const videos = [{ id: V1, root_video_id: null }, { id: V2, root_video_id: V1 }];
  const reports = [report("a", J1, V1, "1"), report("b", J1, V1, "2"), report("c", J2, V2, "3")];
  assert.deepEqual(groupVersions(reports, videos).get(V1).map((row) => row.id), ["b", "c"]);
  assert.equal(collapseToLatest([reports[2]], { reports, videos })[0].version, 2);
});

test("only a report with something to fix offers a re-check", () => {
  assert.deepEqual(["NEEDS_FIXES", "STRATEGIC_REVIEW", "READY", ""].map(canRecheck), [true, true, false, false]);
});

test("a fixed version is linked by the server and copies the earlier extra checks", async () => {
  const response = await submit({ recheckOfJobId: J1, optionalChecks: ["true_peak_headroom"] });
  assert.equal(response.status, 200);
  const { video, job } = created();
  assert.equal(video.root_video_id, V1);
  assert.equal(video.previous_job_id, J1);
  assert.deepEqual(job.options, { optional_checks: ["duration_limit"] });
});

test("V3 is compared with V2 even when it is started from V1", async () => {
  addV2();
  assert.equal((await submit({ recheckOfJobId: J1 })).status, 200);
  assert.equal(created().video.previous_job_id, J2);
  assert.equal(created().video.root_video_id, V1);
});

test("an ordinary upload never writes the version columns", async () => {
  assert.equal((await submit()).status, 200);
  assert.equal("root_video_id" in created().video, false);
  assert.equal("previous_job_id" in created().video, false);
  assert.equal(created().job.options, null);
});

test("the same file, a passed video, a running re-check and bad input are refused before any write", async () => {
  const refused = async (extra, status, pattern) => {
    const response = await submit(extra);
    const body = await response.json();
    assert.equal(response.status, status, JSON.stringify(body));
    assert.match(body.error, pattern);
    assert.equal(created().video, undefined);
    return body;
  };
  await refused({ recheckOfJobId: J1, fileSize: 100, fileSha256: SHA }, 409, new RegExp(IDENTICAL_FILE_MESSAGE));
  await refused({ recheckOfJobId: J1, fileSize: 100 }, 400, /fileSha256/);
  await refused({ recheckOfJobId: "nope" }, 400, /UUID/);
  await refused({ recheckOfJobId: J1, fileSha256: "zz" }, 400, /SHA-256/);
  await refused({ recheckOfJobId: uuid(9) }, 404, /not found/);
  db.analysis_jobs.push({ id: J2, video_id: V1, status: "running", created_by_email: "a@b.lk" });
  assert.equal((await refused({ recheckOfJobId: J1 }, 409, /recheck_running/)).startedBy, "a@b.lk");
  db.analysis_jobs.pop();
  addV2("READY");
  await refused({ recheckOfJobId: J1 }, 409, /nothing left/);
});

test("a different file of the same size is accepted", async () => {
  assert.equal((await submit({ recheckOfJobId: J1, fileSize: 100, fileSha256: "b".repeat(64) })).status, 200);
});

test("the popup information describes the latest version", async () => {
  addV2();
  const { status, body } = await info(J1);
  assert.equal(status, 200);
  assert.equal(body.latestJobId, J2);
  assert.equal(body.nextVersion, 3);
  assert.equal(body.canRecheck, true);
  assert.deepEqual(body.files, [{ version: 1, size: 100, sha256: SHA }, { version: 2, size: 200, sha256: null }]);
  assert.equal(body.running, null);
  assert.equal((await info("nope")).status, 400);
  assert.equal((await info(uuid(9))).status, 404);
});

test("the comparison is mapped worst first, with each version's own picture", () => {
  const image = "data:image/jpeg;base64,AAAA";
  const issue = (title) => ({ title, severity: "MUST_FIX", evidence: { values: { image_key: "k" } }, timestamp_start: 1 });
  const mapped = mapRecheck({
    status: "compared", base_version: 1, version: 2,
    items: [
      { result: "fixed", before: issue("A"), before_job_id: J1 },
      { result: "still_there", before: issue("B"), before_job_id: J1, after: issue("B2") },
      { result: "surprise", before: issue("C") },
    ],
  }, {}, { [J1]: { k: image } });
  assert.deepEqual(mapped.items.map((item) => item.result), ["still_there", "fixed"]);
  assert.equal(mapped.items[0].before.image, image);
  assert.equal(mapped.items[0].after.image, undefined);
  assert.deepEqual(mapped.counts, { still_there: 1, new: 0, please_check: 0, fixed: 1 });
  assert.equal(mapRecheck(undefined), null);
});

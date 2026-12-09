import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
process.env.ADMIN_OVERRIDE_KEY = "test-admin-secret";

const {
  AUTOMATED_QC_RUN_TYPE,
  findAutomatedPredictionRunByJobId,
  resolvePredictionRun,
} = await import("../src/lib/predictionRunLookup.js");
const { GET: getReport } = await import("../src/app/api/analyze/[jobId]/report/route.js");
const { POST: postLink } = await import("../src/app/api/prediction/link-post/route.js");
const { POST: postUnlink } = await import("../src/app/api/prediction/unlink-post/route.js");
const { GET: getCheckpoints } = await import("../src/app/api/prediction/checkpoints/route.js");

const JOB_ID = "11111111-1111-4111-8111-111111111111";
const VIDEO_ID = "22222222-2222-4222-8222-222222222222";
const QC_RUN = {
  id: "33333333-3333-4333-8333-333333333333",
  job_id: JOB_ID,
  video_id: VIDEO_ID,
  run_type: "automated_post_qc",
  platform: "instagram",
  p25_views: 1000,
  p50_views: 2000,
  p75_views: 4000,
  calibration_factor: 1.0,
  presenter_spread_multiplier: 0.8,
  is_new_presenter: false,
  published_post_url: null,
  published_platform_post_id: null,
  published_at: null,
  post_linked_at: null,
  is_link_locked: false,
  created_at: "2026-12-01T10:00:00.000Z",
};
const NEWER_WHAT_IF_RUN = {
  ...QC_RUN,
  id: "44444444-4444-4444-8444-444444444444",
  run_type: "what_if_scenario",
  p50_views: 99999,
  created_at: "2026-12-01T12:00:00.000Z",
};

function makeFakeSupabase(rows) {
  const seen = [];
  return {
    seen,
    from(table) {
      const filters = [];
      let orderCol = null;
      let orderAsc = true;
      let limitCount = null;
      const builder = {
        select() { return builder; },
        eq(col, val) {
          filters.push({ col, val });
          return builder;
        },
        order(col, opts = {}) {
          orderCol = col;
          orderAsc = opts.ascending !== false;
          return builder;
        },
        limit(n) {
          limitCount = n;
          return builder;
        },
        _exec() {
          seen.push({ table, filters: [...filters], orderCol, orderAsc, limitCount });
          let matched = rows.filter((row) =>
            filters.every(({ col, val }) => row[col] === val),
          );
          if (orderCol) {
            matched = [...matched].sort((a, b) => {
              const av = String(a[orderCol] ?? "");
              const bv = String(b[orderCol] ?? "");
              return orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
            });
          }
          if (limitCount != null) matched = matched.slice(0, limitCount);
          return matched;
        },
        then(resolve, reject) {
          try {
            const matched = builder._exec();
            return Promise.resolve({ data: matched, error: null }).then(resolve, reject);
          } catch (err) {
            return Promise.reject(err).then(resolve, reject);
          }
        },
        async maybeSingle() {
          const matched = builder._exec();
          return { data: matched[0] || null, error: null };
        },
      };
      return builder;
    },
  };
}

let predictionRows;
let unlinkRpcCalls;
let linkPatchIds;

function installMockPostgrest() {
  predictionRows = [QC_RUN, NEWER_WHAT_IF_RUN];
  unlinkRpcCalls = [];
  linkPatchIds = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(typeof input === "string" ? input : input.url));
    const method = (init.method || "GET").toUpperCase();
    const path = url.pathname;

    if (path.endsWith("/rpc/record_admin_auth_attempt")) {
      return new Response(JSON.stringify([{ allowed: true, retry_after_seconds: 0 }]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (path.endsWith("/rpc/link_prediction_post")) {
      const body = JSON.parse(init.body || "{}");
      linkPatchIds.push(body.p_prediction_run_id);
      return new Response(
        JSON.stringify([{
          outcome: "linked",
          prediction_run_id: body.p_prediction_run_id,
          job_id: JOB_ID,
          link_generation: 1,
          published_post_url: body.p_published_post_url,
          published_platform_post_id: body.p_published_platform_post_id ?? null,
          published_at: body.p_published_at,
          post_linked_at: "2026-12-01T12:00:00.000Z",
          is_link_locked: true,
          jobs_created: Array.isArray(body.p_jobs) ? body.p_jobs.length : 0,
        }]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    if (path.endsWith("/rpc/unlink_prediction_post")) {
      const body = JSON.parse(init.body || "{}");
      unlinkRpcCalls.push(body);
      return new Response(
        JSON.stringify([{
          prediction_run_id: body.p_prediction_run_id,
          previous_url: "https://instagram.com/p/abc",
          previous_linked_at: "2026-12-01T11:00:00.000Z",
          actuals_deleted: 0,
        }]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    if (path.endsWith("/analysis_jobs")) {
      return new Response(
        JSON.stringify({ id: JOB_ID, video_id: VIDEO_ID, status: "completed", error_message: null }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    if (path.endsWith("/videos")) {
      return new Response(
        JSON.stringify({ filename: "clip.mp4" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    if (path.endsWith("/reports")) {
      return new Response(
        JSON.stringify([{
          id: "report-1",
          job_id: JOB_ID,
          verdict: "READY",
          status: "completed",
          prediction_status: "UNLOCKED",
          must_fix_count: 0,
          recommended_count: 0,
          strategic_count: 0,
          full_report_json: {
            artifacts: {
              prediction: { p25: 1000, p50: 2000, p75: 4000, confidence: 85, status: "ok" },
            },
          },
        }]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    if (path.endsWith("/findings") || path.endsWith("/prediction_actuals")) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (path.endsWith("/content_features")) {
      return new Response(JSON.stringify(null), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (path.endsWith("/prediction_runs") && method === "GET") {
      const idFilter = url.searchParams.get("id");
      const jobFilter = url.searchParams.get("job_id");
      const typeFilter = url.searchParams.get("run_type");
      let matched = [...predictionRows];
      if (idFilter?.startsWith("eq.")) matched = matched.filter((r) => r.id === idFilter.slice(3));
      if (jobFilter?.startsWith("eq.")) matched = matched.filter((r) => r.job_id === jobFilter.slice(3));
      if (typeFilter?.startsWith("eq.")) matched = matched.filter((r) => r.run_type === typeFilter.slice(3));
      const order = url.searchParams.get("order") || "";
      if (order.startsWith("created_at.desc")) {
        matched.sort((a, b) => b.created_at.localeCompare(a.created_at));
      }
      const accept = String(init.headers?.Accept || init.headers?.accept || "");
      const payload = accept.includes("application/vnd.pgrst.object+json") ? (matched[0] || null) : matched;
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (path.endsWith("/prediction_runs") && method === "PATCH") {
      const idFilter = url.searchParams.get("id") || "";
      const id = idFilter.startsWith("eq.") ? idFilter.slice(3) : null;
      linkPatchIds.push(id);
      return new Response(JSON.stringify([{ id }]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
}

beforeEach(() => {
  installMockPostgrest();
});

test("findAutomatedPredictionRunByJobId filters to automated_post_qc so a newer what-if row never wins", async () => {
  const olderQc = { ...QC_RUN, id: "qc-older", created_at: "2026-12-01T08:00:00.000Z" };
  const newerQc = { ...QC_RUN, id: "qc-newer", created_at: "2026-12-01T10:00:00.000Z" };
  const supabase = makeFakeSupabase([olderQc, newerQc, NEWER_WHAT_IF_RUN]);

  const { data } = await findAutomatedPredictionRunByJobId(supabase, JOB_ID);
  assert.equal(data.id, "qc-newer");
  assert.equal(data.run_type, AUTOMATED_QC_RUN_TYPE);
  assert.deepEqual(supabase.seen[0].filters, [
    { col: "job_id", val: JOB_ID },
    { col: "run_type", val: "automated_post_qc" },
  ]);
});

test("findAutomatedPredictionRunByJobId filters by platform and refuses ambiguous multi-platform lookup without platform", async () => {
  const ttRun = { ...QC_RUN, id: "tt-run", platform: "tiktok", created_at: "2026-12-01T10:00:00.000Z" };
  const igRun = { ...QC_RUN, id: "ig-run", platform: "instagram", created_at: "2026-12-01T10:01:00.000Z" };
  const fbRun = { ...QC_RUN, id: "fb-run", platform: "facebook", created_at: "2026-12-01T10:02:00.000Z" };
  const supabase = makeFakeSupabase([ttRun, igRun, fbRun]);

  const igRes = await findAutomatedPredictionRunByJobId(supabase, JOB_ID, "*", "instagram");
  assert.equal(igRes.error, null);
  assert.equal(igRes.data.id, "ig-run");

  const ttRes = await findAutomatedPredictionRunByJobId(supabase, JOB_ID, "*", "tiktok");
  assert.equal(ttRes.error, null);
  assert.equal(ttRes.data.id, "tt-run");

  const ambiguous = await findAutomatedPredictionRunByJobId(supabase, JOB_ID);
  assert.equal(ambiguous.data, null);
  assert.equal(ambiguous.error?.code, "AMBIGUOUS_PREDICTION_RUN");
});

test("resolvePredictionRun by predictionRunId keeps current behaviour without run_type filter", async () => {
  const supabase = makeFakeSupabase([QC_RUN, NEWER_WHAT_IF_RUN]);
  const { data } = await resolvePredictionRun(supabase, { predictionRunId: NEWER_WHAT_IF_RUN.id });
  assert.equal(data.id, NEWER_WHAT_IF_RUN.id);
  assert.equal(data.run_type, "what_if_scenario");
  assert.deepEqual(supabase.seen[0].filters, [{ col: "id", val: NEWER_WHAT_IF_RUN.id }]);
});

test("report route selects automated_post_qc row even when a newer what-if row exists for the job", async () => {
  const res = await getReport(new Request(`http://localhost/api/analyze/${JOB_ID}/report`), {
    params: Promise.resolve({ jobId: JOB_ID }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.prediction.id, QC_RUN.id);
});

test("link-post by jobId selects automated_post_qc row even when a newer what-if row exists", async () => {
  const res = await postLink(new Request("http://localhost/api/prediction/link-post", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jobId: JOB_ID,
      publishedPostUrl: "https://instagram.com/p/newpost",
      publishedAt: "2026-12-01T10:00:00.000Z",
    }),
  }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.predictionRunId, QC_RUN.id);
  assert.deepEqual(linkPatchIds, [QC_RUN.id]);
});

test("link-post by predictionRunId still rejects a what-if run with 400", async () => {
  const res = await postLink(new Request("http://localhost/api/prediction/link-post", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      predictionRunId: NEWER_WHAT_IF_RUN.id,
      publishedPostUrl: "https://instagram.com/p/newpost",
      publishedAt: "2026-12-01T10:00:00.000Z",
    }),
  }));
  assert.equal(res.status, 400);
});

test("unlink-post by jobId targets automated_post_qc row even when a newer what-if row exists", async () => {
  const res = await postUnlink(new Request("http://localhost/api/prediction/unlink-post", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-admin-key": "test-admin-secret",
    },
    body: JSON.stringify({ jobId: JOB_ID }),
  }));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.predictionRunId, QC_RUN.id);
  assert.equal(unlinkRpcCalls.length, 1);
  assert.equal(unlinkRpcCalls[0].p_prediction_run_id, QC_RUN.id);
});

test("checkpoints GET by jobId selects automated_post_qc row even when a newer what-if row exists", async () => {
  const res = await getCheckpoints(
    new Request(`http://localhost/api/prediction/checkpoints?jobId=${JOB_ID}`),
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.predictionRunId, QC_RUN.id);
  assert.equal(body.predictedP50, QC_RUN.p50_views);
});

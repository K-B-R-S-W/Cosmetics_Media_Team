import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";

const { GET: getCalibration } = await import("../src/app/api/prediction/calibration/route.js");
const { GET: getDashboard } = await import("../src/app/api/dashboard/route.js");
const { GET: getCheckpoints } = await import("../src/app/api/prediction/checkpoints/route.js");
const { GET: getReport } = await import("../src/app/api/analyze/[jobId]/report/route.js");

const JOB_ID = "11111111-1111-4111-8111-111111111111";
const VIDEO_ID = "22222222-2222-4222-8222-222222222222";
const RUN_ID = "33333333-3333-4333-8333-333333333333";

const RUN_GEN2 = {
  id: RUN_ID,
  job_id: JOB_ID,
  video_id: VIDEO_ID,
  run_type: "automated_post_qc",
  platform: "instagram",
  p25_views: 8000,
  p50_views: 10000,
  p75_views: 12000,
  content_type: "product",
  product_category: "skincare",
  timing_score: 1.0,
  is_new_presenter: false,
  novelty_penalty_applied: false,
  published_post_url: "https://instagram.com/reel/post-b",
  published_at: "2026-12-01T10:00:00.000Z",
  post_linked_at: "2026-12-01T10:00:00.000Z",
  is_link_locked: true,
  link_generation: 2,
  is_test: false,
};

const TEST_RUN = {
  ...RUN_GEN2,
  id: "44444444-4444-4444-8444-444444444444",
  link_generation: 1,
  is_test: true,
};

const ALL_ACTUALS = [
  {
    id: "act-gen1-stale",
    prediction_run_id: RUN_ID,
    checkpoint: "24h",
    actual_views: 50000,
    recorded_at: "2026-12-02T10:00:00.000Z",
    link_generation: 1,
    status: "on_time",
    prediction_runs: RUN_GEN2,
  },
  {
    id: "act-gen2-late",
    prediction_run_id: RUN_ID,
    checkpoint: "72h",
    actual_views: 40000,
    recorded_at: "2026-12-04T20:00:00.000Z",
    link_generation: 2,
    status: "late",
    prediction_runs: RUN_GEN2,
  },
  {
    id: "act-test",
    prediction_run_id: TEST_RUN.id,
    checkpoint: "24h",
    actual_views: 60000,
    recorded_at: "2026-12-02T10:00:00.000Z",
    link_generation: 1,
    status: "on_time",
    prediction_runs: TEST_RUN,
  },
  {
    id: "act-gen2-ontime",
    prediction_run_id: RUN_ID,
    checkpoint: "24h",
    actual_views: 11000,
    recorded_at: "2026-12-02T11:00:00.000Z",
    link_generation: 2,
    status: "on_time",
    prediction_runs: RUN_GEN2,
  },
];

const GEN2_JOBS = [
  {
    checkpoint: "24h",
    status: "succeeded",
    attempts: 1,
    due_at: "2026-12-02T10:00:00.000Z",
    next_attempt_at: null,
    last_error_code: null,
    link_generation: 2,
  },
  {
    checkpoint: "72h",
    status: "retry",
    attempts: 2,
    due_at: "2026-12-04T10:00:00.000Z",
    next_attempt_at: "2026-12-04T12:00:00.000Z",
    last_error_code: "provider_error",
    link_generation: 2,
  },
];

function installMockSupabase() {
  globalThis.fetch = async (input) => {
    const url = new URL(String(typeof input === "string" ? input : input.url));
    const path = url.pathname;

    if (path.endsWith("/prediction_calibration")) {
      return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (path.endsWith("/content_features")) {
      return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (path.endsWith("/prediction_actuals")) {
      let rows = [...ALL_ACTUALS];
      const runFilter = url.searchParams.get("prediction_run_id");
      const genFilter = url.searchParams.get("link_generation");
      if (runFilter?.startsWith("eq.")) {
        rows = rows.filter((r) => r.prediction_run_id === runFilter.slice(3));
      }
      if (genFilter?.startsWith("eq.")) {
        rows = rows.filter((r) => Number(r.link_generation) === Number(genFilter.slice(3)));
      }
      return new Response(JSON.stringify(rows), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (path.endsWith("/prediction_checkpoint_jobs")) {
      let rows = [...GEN2_JOBS];
      const genFilter = url.searchParams.get("link_generation");
      if (genFilter?.startsWith("eq.")) {
        rows = rows.filter((r) => Number(r.link_generation) === Number(genFilter.slice(3)));
      }
      return new Response(JSON.stringify(rows), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (path.endsWith("/prediction_runs")) {
      return new Response(JSON.stringify(RUN_GEN2), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (path.endsWith("/analysis_jobs")) {
      return new Response(JSON.stringify({ id: JOB_ID, video_id: VIDEO_ID, status: "completed", error_message: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (path.endsWith("/videos") || path.endsWith("/findings") || path.endsWith("/reports") || path.endsWith("/competitor_posts") || path.endsWith("/competitors") || path.endsWith("/competitor_profile_snapshots")) {
      if (path.endsWith("/videos") && url.searchParams.get("select") === "filename") {
        return new Response(JSON.stringify({ filename: "clip.mp4" }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (path.endsWith("/reports") && url.searchParams.get("job_id")) {
        return new Response(
          JSON.stringify([
            {
              id: "rep-1",
              job_id: JOB_ID,
              verdict: "READY",
              status: "completed",
              prediction_status: "UNLOCKED",
              must_fix_count: 0,
              recommended_count: 0,
              strategic_count: 0,
              full_report_json: {
                artifacts: {
                  prediction: { p25: 8000, p50: 10000, p75: 12000, confidence: 85, status: "ok" },
                },
              },
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json", "content-range": "0-0/0" },
      });
    }
    return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
  };
}

test("all readers exclude stale link_generation, is_test, and non-on_time actuals from MAPE/calibration", async () => {
  installMockSupabase();

  const calRes = await getCalibration(new Request("http://localhost/api/prediction/calibration"));
  assert.equal(calRes.status, 200);
  const calBody = await calRes.json();
  assert.equal(calBody.totalSamples, 1);
  assert.equal(calBody.overallMape, 10);

  const dashRes = await getDashboard();
  assert.equal(dashRes.status, 200);
  const dashBody = await dashRes.json();
  assert.equal(dashBody.calibrationMape, "10.0%");
  // Only the on-time reading of the current link counts: not the stale, late or test one.
  assert.equal(dashBody.actualsCount, 1);

  const cpRes = await getCheckpoints(new Request(`http://localhost/api/prediction/checkpoints?predictionRunId=${RUN_ID}`));
  assert.equal(cpRes.status, 200);
  const cpBody = await cpRes.json();
  assert.ok(cpBody.checkpoints.every((c) => c.linkGeneration === 2));
  assert.ok(!cpBody.checkpoints.some((c) => c.id === "act-gen1-stale"));
  const cp72 = cpBody.statusGrid.find((g) => g.checkpoint === "72h");
  assert.equal(cp72.jobStatus, "retry");
  assert.equal(cp72.attempts, 2);
  assert.equal(cp72.errorCode, "provider_error");

  const repRes = await getReport(new Request(`http://localhost/api/analyze/${JOB_ID}/report`), {
    params: Promise.resolve({ jobId: JOB_ID }),
  });
  assert.equal(repRes.status, 200);
  const repBody = await repRes.json();
  assert.ok(repBody.prediction.actualCheckpoints.every((a) => a.link_generation === 2));
  assert.ok(!repBody.prediction.actualCheckpoints.some((a) => a.id === "act-gen1-stale"));
});

test("the Dashboard counts videos, not readings, behind the forecast error", async () => {
  installMockSupabase();
  const reading = (id, run, checkpoint) => ({
    ...ALL_ACTUALS[3], id, prediction_run_id: run.id, checkpoint, prediction_runs: run,
  });
  const otherPlatform = { ...RUN_GEN2, id: "55555555-5555-4555-8555-555555555555", platform: "tiktok" };
  const otherVideo = {
    ...RUN_GEN2, id: "66666666-6666-4666-8666-666666666666", video_id: "77777777-7777-4777-8777-777777777777",
  };
  const extra = [
    reading("same-video-72h", RUN_GEN2, "72h"),
    reading("same-video-tiktok", otherPlatform, "24h"),
    reading("other-video", otherVideo, "24h"),
  ];
  ALL_ACTUALS.push(...extra);
  try {
    const body = await (await getDashboard()).json();
    assert.equal(body.calibrationMape, "10.0%");
    assert.equal(body.actualsCount, 2);
  } finally {
    ALL_ACTUALS.splice(-extra.length);
  }
});

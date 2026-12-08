import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";

const {
  BUILTIN_PRESENTER_OPTIONS,
  deriveDefaultPresenter,
  mapTalentToSignature,
  predictPerformance,
} = await import("../src/lib/whatIfEngine.js");
const { POST } = await import("../src/app/api/what-if/route.js");

const POOL_ROWS = Array.from({ length: 12 }, (_, idx) => ({
  id: `own-${idx + 1}`,
  views: 10000 + idx * 2000,
  posted_at: "2026-11-15T12:00:00.000Z",
  content_type: "product",
  product_category: "skincare",
}));

const CLUSTER_BEYOND_TOP_20 = {
  id: "55555555-5555-4555-8555-555555555555",
  cluster_label: "Dilini",
  sample_count: 1,
  avg_views: 18500,
};

let insertedRuns;
let clusterQueries;
let clusterErrorResponse;

function installMockPostgrest() {
  insertedRuns = [];
  clusterQueries = [];
  clusterErrorResponse = null;
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(typeof input === "string" ? input : input.url));
    const method = (init.method || "GET").toUpperCase();
    const path = url.pathname;

    if (path.endsWith("/presenter_clusters") && method === "GET") {
      const idFilter = url.searchParams.get("id") || "";
      const id = idFilter.startsWith("eq.") ? idFilter.slice(3) : null;
      clusterQueries.push(id);
      if (clusterErrorResponse) {
        return new Response(JSON.stringify(clusterErrorResponse.body), {
          status: clusterErrorResponse.status,
          headers: { "content-type": "application/json" },
        });
      }
      const found = id === CLUSTER_BEYOND_TOP_20.id ? CLUSTER_BEYOND_TOP_20 : null;
      return new Response(JSON.stringify(found), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (path.endsWith("/own_posts")) {
      return new Response(JSON.stringify(POOL_ROWS), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (path.endsWith("/competitor_posts")) {
      return new Response(JSON.stringify([]), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (path.endsWith("/prediction_calibration")) {
      return new Response(JSON.stringify(null), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    if (path.endsWith("/prediction_runs") && method === "POST") {
      const body = JSON.parse(init.body || "{}");
      insertedRuns.push(body);
      return new Response(JSON.stringify({ id: "saved-run-1" }), {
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

function postWhatIf(body) {
  return POST(new Request("http://localhost/api/what-if", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }));
}

beforeEach(() => {
  installMockPostgrest();
});

test("deriveDefaultPresenter handles no video, new presenter, voiceover, id match, label match, and unmatched", () => {
  const options = [
    ...BUILTIN_PRESENTER_OPTIONS,
    { id: "cluster-uuid-1", cluster_label: "Anushka", label: "Anushka (12,000 avg views)" },
  ];

  assert.deepEqual(deriveDefaultPresenter(null, options), {
    id: "NEW_TALENT",
    unmatched: false,
    unmatchedLabel: null,
  });

  assert.deepEqual(
    deriveDefaultPresenter({ isNewPresenter: true, presenterSpreadMultiplier: 1.45, presenterClusterId: "Anushka" }, options),
    { id: "NEW_TALENT", unmatched: false, unmatchedLabel: null },
  );

  assert.deepEqual(
    deriveDefaultPresenter({ isNewPresenter: false, presenterSpreadMultiplier: 1.0, presenterClusterId: null }, options),
    { id: "VOICEOVER", unmatched: false, unmatchedLabel: null },
  );

  assert.deepEqual(
    deriveDefaultPresenter({ isNewPresenter: false, presenterSpreadMultiplier: 0.8, presenterClusterId: "cluster-uuid-1" }, options),
    { id: "cluster-uuid-1", unmatched: false, unmatchedLabel: null },
  );

  assert.deepEqual(
    deriveDefaultPresenter({ isNewPresenter: false, presenterSpreadMultiplier: 0.8, presenterClusterId: "Anushka" }, options),
    { id: "cluster-uuid-1", unmatched: false, unmatchedLabel: null },
  );

  assert.deepEqual(
    deriveDefaultPresenter({ isNewPresenter: false, presenterSpreadMultiplier: 0.8, presenterClusterId: "Cluster_99" }, options),
    { id: "NEW_TALENT", unmatched: true, unmatchedLabel: "Cluster_99" },
  );
});

test("POST /api/what-if rejects null or missing presenter id with 400 invalid_presenter_id", async () => {
  for (const presenterSignature of [null, undefined, {}, { id: null }, { id: "" }, { id: "   " }]) {
    const res = await postWhatIf({
      mode: "pre_production",
      platform: "instagram",
      contentType: "product",
      productCategory: "skincare",
      presenterSignature,
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, "invalid_presenter_id");
  }
});

test("POST /api/what-if rejects malformed and unknown presenter ids with 400 invalid_presenter_id", async () => {
  const malformedRes = await postWhatIf({
    mode: "pre_production",
    platform: "instagram",
    contentType: "product",
    productCategory: "skincare",
    presenterSignature: { id: "talent_alpha" },
  });
  assert.equal(malformedRes.status, 400);
  assert.equal((await malformedRes.json()).error, "invalid_presenter_id");
  assert.deepEqual(clusterQueries, []);

  const unknownUuid = "66666666-6666-4666-8666-666666666666";
  const unknownRes = await postWhatIf({
    mode: "pre_production",
    platform: "instagram",
    contentType: "product",
    productCategory: "skincare",
    presenterSignature: { id: unknownUuid },
  });
  assert.equal(unknownRes.status, 400);
  assert.equal((await unknownRes.json()).error, "invalid_presenter_id");
  assert.deepEqual(clusterQueries, [unknownUuid]);

  clusterErrorResponse = {
    status: 400,
    body: { code: "22P02", message: "invalid input syntax for type uuid" },
  };
  const pgMalformedRes = await postWhatIf({
    mode: "pre_production",
    platform: "instagram",
    contentType: "product",
    productCategory: "skincare",
    presenterSignature: { id: unknownUuid },
  });
  assert.equal(pgMalformedRes.status, 400);
  assert.equal((await pgMalformedRes.json()).error, "invalid_presenter_id");
});

test("POST /api/what-if routes unexpected presenter_clusters DB errors through internalError (500)", async () => {
  const validUuid = "77777777-7777-4777-8777-777777777777";
  clusterErrorResponse = {
    status: 503,
    body: { code: "57014", message: "upstream database unavailable" },
  };
  const res = await postWhatIf({
    mode: "pre_production",
    platform: "instagram",
    contentType: "product",
    productCategory: "skincare",
    presenterSignature: { id: validUuid },
  });
  assert.equal(res.status, 500);
  const body = await res.json();
  assert.notEqual(body.error, "invalid_presenter_id");
  assert.ok(body.requestId);
});

test("POST /api/what-if rejects unknown or null presenter id in customScenarios of type presenter", async () => {
  for (const talent of [null, { id: "" }, { id: "does_not_exist" }]) {
    const res = await postWhatIf({
      mode: "video_linked",
      platform: "instagram",
      contentType: "product",
      productCategory: "skincare",
      presenterSignature: { id: "NEW_TALENT" },
      customScenarios: [{ type: "presenter", talent }],
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.error, "invalid_presenter_id");
  }
});

test("POST /api/what-if resolves NEW_TALENT, VOICEOVER, and DB cluster by id with matching label and multiplier", async () => {
  const cases = [
    {
      input: { id: "NEW_TALENT" },
      expected: { id: "NEW_TALENT", label: "New / Unvetted Presenter", multiplier: 1.45 },
    },
    {
      input: { id: "VOICEOVER" },
      expected: { id: "VOICEOVER", label: "Voiceover / Product Only", multiplier: 1.0 },
    },
    {
      input: { id: CLUSTER_BEYOND_TOP_20.id },
      expected: { id: CLUSTER_BEYOND_TOP_20.id, label: "Dilini", multiplier: 0.8 },
    },
  ];

  for (const c of cases) {
    const res = await postWhatIf({
      mode: "video_linked",
      platform: "instagram",
      contentType: "product",
      productCategory: "skincare",
      presenterSignature: c.input,
      customScenarios: [{ type: "presenter", talent: { id: "VOICEOVER" } }],
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.presenter_applied, c.expected);

    const engineSig = mapTalentToSignature(
      c.input.id === CLUSTER_BEYOND_TOP_20.id ? CLUSTER_BEYOND_TOP_20 : c.input,
    );
    assert.equal(body.presenter_applied.label, engineSig.label);
    assert.equal(body.presenter_applied.multiplier, engineSig.confidenceSpreadMultiplier);
  }
});

test("saved what-if scenarios store presenter_id and presenter_label in scenario_params", async () => {
  const res = await postWhatIf({
    mode: "video_linked",
    jobId: "11111111-1111-4111-8111-111111111111",
    platform: "instagram",
    contentType: "product",
    productCategory: "skincare",
    presenterSignature: { id: CLUSTER_BEYOND_TOP_20.id },
    customScenarios: [{ type: "hook", noveltyRisk: "LOW" }],
    saveScenario: true,
    scenarioToSave: {
      data_status: "ok",
      scenario_name: "Shift Format to tutorial",
      variable_changed: "content_type",
      old_val: "product",
      new_val: "tutorial",
      p25_views: 12000,
      p50_views: 20000,
      p75_views: 30000,
      narrative: "Test narrative",
    },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.savedRunId, "saved-run-1");
  assert.equal(insertedRuns.length, 1);
  assert.equal(insertedRuns[0].scenario_params.presenter_id, CLUSTER_BEYOND_TOP_20.id);
  assert.equal(insertedRuns[0].scenario_params.presenter_label, "Dilini");
});

test("predictPerformance default presenter is NEW_TALENT rather than talent_001", () => {
  const result = predictPerformance({
    platform: "instagram",
    productCategory: "skincare",
    ownPostViews: POOL_ROWS.map((r) => r.views),
    competitorPostViews: [],
  });
  assert.equal(result.presenter_cluster_id, null);
  assert.equal(result.presenter_uncertainty_factor, 1.45);
});

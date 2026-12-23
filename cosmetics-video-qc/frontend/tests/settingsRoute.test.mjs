import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
delete process.env.VERCEL;
delete process.env.GEMINI_MODEL;
delete process.env.DAILY_BUDGET_USD;

const RULES = {
  brand: { prohibitedClaims: "cure", mandatoryCta: "shop", transformationDisclaimer: "varies" },
  brand_rules: { prohibited_claims: "cure", mandatory_cta: "shop", transformation_disclaimer: "varies" },
  platforms: { hookWindowSec: 3, targetLufs: "-14.0 LUFS" },
  platform_thresholds: { hook_window_sec: 3, min_scene_changes: 2, target_lufs: "-14.0 LUFS" },
  cost: { dailySpendCap: 5, monthlyBudgetCeiling: 50 },
  budget_guardrails: { daily_spend_cap: 5, monthly_budget_ceiling: 50 },
};

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "settings-route-"));
const BACKEND = path.join(ROOT, "backend");
const RULES_PATH = path.join(BACKEND, "rules.json");
const ENV_PATH = path.join(BACKEND, ".env");
fs.mkdirSync(BACKEND, { recursive: true });
fs.writeFileSync(ENV_PATH, "DAILY_BUDGET_USD=5\n", "utf8");
process.chdir(ROOT);

function resetRules() {
  fs.writeFileSync(RULES_PATH, JSON.stringify(RULES, null, 2), "utf8");
}

resetRules();

const { GET, POST } = await import("../src/app/api/settings/route.js");

let supabaseError = null;

function installPostgrest() {
  globalThis.fetch = async (input, init = {}) => {
    const url = String(typeof input === "string" ? input : input.url);
    if (url.includes("/rest/v1/settings")) {
      if (supabaseError) {
        return new Response(JSON.stringify({ message: supabaseError }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify([]), {
        status: (init.method || "GET").toUpperCase() === "GET" ? 200 : 201,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
  };
}

function settingsRequest(body) {
  return POST(new Request("http://localhost/api/settings", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }));
}

function savedRules() {
  try {
    return JSON.parse(fs.readFileSync(RULES_PATH, "utf8"));
  } catch {
    return null;
  }
}

test("a failed Supabase upsert returns 500 instead of claiming success", async () => {
  resetRules();
  supabaseError = "insert failed";
  installPostgrest();
  const response = await settingsRequest({ brand: { prohibitedClaims: "x" } });
  assert.equal(response.status, 500);
  const payload = await response.json();
  assert.equal(payload.error, "Internal server error");
  assert.equal(typeof payload.requestId, "string");
  assert.doesNotMatch(JSON.stringify(payload), /insert failed/i);
});

test("a partial POST keeps the saved brand, platforms and cost", async () => {
  resetRules();
  supabaseError = null;
  installPostgrest();
  const response = await settingsRequest({ cost: { monthlyBudgetCeiling: 60 } });
  assert.equal(response.status, 200);
  const saved = savedRules();
  assert.deepEqual(saved.brand, RULES.brand);
  assert.deepEqual(saved.platforms, RULES.platforms);
  assert.equal(saved.cost.monthlyBudgetCeiling, 60);
  assert.equal(saved.cost.dailySpendCap, 5, "an omitted cost key keeps its saved value");
  assert.equal(saved.budget_guardrails.monthly_budget_ceiling, 60);
  assert.equal(saved.budget_guardrails.daily_spend_cap, 5);
});

test("dailySpendCap must be a finite non-negative number within the sanity bound", async () => {
  supabaseError = null;
  installPostgrest();
  for (const dailySpendCap of [-1, "5", 1001, null]) {
    resetRules();
    const response = await settingsRequest({ cost: { dailySpendCap } });
    assert.equal(response.status, 400, `dailySpendCap=${JSON.stringify(dailySpendCap)}`);
    const payload = await response.json();
    assert.match(payload.error, /dailySpendCap/i);
    assert.deepEqual(savedRules(), RULES, "an invalid body writes nothing");
  }
});

test("a model name with a newline or invalid characters is rejected", async () => {
  supabaseError = null;
  installPostgrest();
  for (const primaryVisionModel of ["gemini-3.1-pro-preview\nGEMINI_API_KEY=x", "bad model", "a".repeat(81)]) {
    resetRules();
    const response = await settingsRequest({ cost: { primaryVisionModel } });
    assert.equal(response.status, 400, JSON.stringify(primaryVisionModel));
    assert.match((await response.json()).error, /primaryVisionModel/i);
    assert.deepEqual(savedRules(), RULES);
  }
});

test("GET and POST share one default vision model", async () => {
  resetRules();
  supabaseError = null;
  installPostgrest();
  const getResponse = await GET();
  assert.equal(getResponse.status, 200);
  const getPayload = await getResponse.json();
  const defaultModel = getPayload.cost.primaryVisionModel;
  assert.match(defaultModel, /^[A-Za-z0-9._/:-]{1,80}$/);

  await settingsRequest({ cost: { monthlyBudgetCeiling: 55 } });
  const saved = savedRules();
  assert.equal(saved.budget_guardrails.primary_vision_model, defaultModel);
});

// ------------------------------------------------------------------- R2-8 ---

test("R2-8 non-object sections are rejected", async () => {
  supabaseError = null;
  installPostgrest();
  const invalid = [
    { brand: [] },
    { brand: "prohibited" },
    { brand: null },
    { platforms: ["tiktok"] },
    { platforms: 7 },
    { cost: [] },
  ];
  for (const body of invalid) {
    resetRules();
    const response = await settingsRequest(body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.match((await response.json()).error, /must be an object/i);
    assert.deepEqual(savedRules(), RULES, "an invalid body writes nothing");
  }
});

test("R2-8 unknown keys are dropped, and a full valid POST round-trips", async () => {
  resetRules();
  supabaseError = null;
  installPostgrest();
  const body = {
    brand: {
      prohibitedClaims: "cure everything",
      mandatoryCta: "shop now",
      transformationDisclaimer: "results vary",
      injected: "DROP TABLE",
    },
    platforms: {
      hookWindowSec: 4,
      minSceneChanges: 3,
      targetLufs: "-13.0 LUFS",
      voiceMusicHeadroom: "+5.0 dB",
      tiktokMaxDuration: "45s max",
      reelsMaxDuration: "80s max",
      shortsMaxDuration: "50s max",
      injected: "nope",
    },
    cost: {
      dailySpendCap: 7,
      monthlyBudgetCeiling: 70,
      primaryVisionModel: "gemini-3.1-pro-preview",
      transcriptionProvider: "Gemini",
      fallbackPolicy: "Single key",
      injected: "nope",
    },
  };
  const response = await settingsRequest(body);
  assert.equal(response.status, 200);
  const saved = savedRules();
  assert.deepEqual(saved.brand, {
    prohibitedClaims: "cure everything",
    mandatoryCta: "shop now",
    transformationDisclaimer: "results vary",
  });
  assert.deepEqual(saved.platforms, {
    hookWindowSec: 4,
    minSceneChanges: 3,
    targetLufs: "-13.0 LUFS",
    voiceMusicHeadroom: "+5.0 dB",
    tiktokMaxDuration: "45s max",
    reelsMaxDuration: "80s max",
    shortsMaxDuration: "50s max",
  });
  assert.equal(saved.cost.dailySpendCap, 7);
  assert.equal(saved.cost.injected, undefined);
  assert.equal(saved.brand.injected, undefined);
  assert.equal(saved.platforms.injected, undefined);
});

test("the length limits are saved in seconds for all four platforms", async () => {
  resetRules();
  supabaseError = null;
  installPostgrest();
  const response = await settingsRequest({ platforms: {
    tiktokMaxDuration: "3 min", reelsMaxDuration: "180", shortsMaxDuration: "", facebookMaxDuration: "90s max",
  } });
  assert.equal(response.status, 200);
  const saved = savedRules().platform_thresholds;
  assert.deepEqual(["tiktok", "instagram", "youtube", "facebook"].map((name) => saved[name].max_duration_sec), [180, 180, 180, 90]);
});

test("R2-8 section strings are bounded and reject control characters", async () => {
  supabaseError = null;
  installPostgrest();
  for (const body of [
    { brand: { prohibitedClaims: "a".repeat(2001) } },
    { brand: { mandatoryCta: "shop\nnow" } },
    { platforms: { targetLufs: "-14\u0000" } },
  ]) {
    resetRules();
    const response = await settingsRequest(body);
    assert.equal(response.status, 400);
    assert.deepEqual(savedRules(), RULES);
  }
});

import { NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { getServerSupabase } from "@/lib/supabaseServer";

export const dynamic = "force-dynamic";
export const revalidate = 0;

// The backend's agents/base.py DEFAULT_MODEL. GET and POST must agree so a
// settings round-trip never silently changes the model.
export const DEFAULT_VISION_MODEL = "gemini-3.1-pro-preview";
export const MAX_DAILY_SPEND_CAP = 1000;
const MODEL_NAME_PATTERN = /^[A-Za-z0-9._\/:-]{1,80}$/;

function validateCost(cost) {
  if (cost === undefined) return null;
  if (!cost || typeof cost !== "object" || Array.isArray(cost)) {
    return "cost must be an object";
  }
  if (cost.dailySpendCap !== undefined) {
    const cap = cost.dailySpendCap;
    if (typeof cap !== "number" || !Number.isFinite(cap) || cap < 0 || cap > MAX_DAILY_SPEND_CAP) {
      return `dailySpendCap must be a finite number between 0 and ${MAX_DAILY_SPEND_CAP}`;
    }
  }
  if (cost.primaryVisionModel !== undefined && cost.primaryVisionModel !== "") {
    const model = cost.primaryVisionModel;
    if (typeof model !== "string" || !MODEL_NAME_PATTERN.test(model)) {
      return "primaryVisionModel must be a valid model name (1-80 letters, digits, . _ / : -)";
    }
  }
  return null;
}

function getRulesPath() {
  const candidates = [
    path.resolve(process.cwd(), "../backend/rules.json"),
    path.resolve(process.cwd(), "backend/rules.json"),
    path.resolve(process.cwd(), "rules.json"),
  ];
  return candidates.find((p) => {
    try {
      return fs.existsSync(p);
    } catch (_) {
      return false;
    }
  }) || candidates[0];
}

function getEnvPath() {
  const candidates = [
    path.resolve(process.cwd(), "../backend/.env"),
    path.resolve(process.cwd(), "backend/.env"),
    path.resolve(process.cwd(), ".env"),
  ];
  return candidates.find((p) => {
    try {
      return fs.existsSync(p);
    } catch (_) {
      return false;
    }
  }) || candidates[0];
}

function parseEnv(filePath) {
  try {
    if (!fs.existsSync(filePath)) return {};
    const content = fs.readFileSync(filePath, "utf-8");
    const env = {};
    const lines = content.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx !== -1) {
        const key = trimmed.slice(0, eqIdx).trim();
        const val = trimmed.slice(eqIdx + 1).trim();
        env[key] = val;
      }
    }
    return env;
  } catch (_) {
    return {};
  }
}

function updateEnvFile(filePath, updates) {
  try {
    if (!fs.existsSync(filePath)) return;
    const content = fs.readFileSync(filePath, "utf-8");
    const lines = content.split(/\r?\n/);
    const matched = new Set();

    const newLines = lines.map((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) return line;
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx !== -1) {
        const key = trimmed.slice(0, eqIdx).trim();
        if (key in updates) {
          matched.add(key);
          return `${key}=${updates[key]}`;
        }
      }
      return line;
    });

    for (const [k, v] of Object.entries(updates)) {
      if (!matched.has(k)) {
        newLines.push(`${k}=${v}`);
      }
    }

    fs.writeFileSync(filePath, newLines.join("\n"), "utf-8");
  } catch (_) {}
}

export async function GET() {
  try {
    let appRules = null;
    try {
      const supabase = getServerSupabase();
      const { data, error } = await supabase
        .from("settings")
        .select("key, value")
        .eq("key", "app_rules")
        .maybeSingle();

      if (!error && data && data.value) {
        appRules = data.value;
      }
    } catch (sbErr) {
      console.warn("[Settings GET] Supabase fetch fallback:", sbErr.message);
    }

    const rulesPath = getRulesPath();
    const envPath = getEnvPath();

    let diskRules = {};
    try {
      if (fs.existsSync(rulesPath)) {
        diskRules = JSON.parse(fs.readFileSync(rulesPath, "utf-8"));
      }
    } catch (_) {}

    const env = parseEnv(envPath);
    const rules = appRules || diskRules;

    const brand = rules.brand || {
      prohibitedClaims:
        rules.brand_rules?.prohibited_claims ||
        "cure, permanent cure, 100% cure cystic acne, clinical medicine, instant overnight cure",
      mandatoryCta:
        rules.brand_rules?.mandatory_cta ||
        "Shop at cosmetics.lk, Link in bio, Available in all stores",
      transformationDisclaimer:
        rules.brand_rules?.transformation_disclaimer ||
        "Individual results may vary. For external cosmetic use only.",
    };

    const platforms = rules.platforms || {
      hookWindowSec: rules.platform_thresholds?.hook_window_sec ?? 3.0,
      minSceneChanges: rules.platform_thresholds?.min_scene_changes ?? 2,
      targetLufs: rules.platform_thresholds?.target_lufs || "-14.0 LUFS",
      voiceMusicHeadroom: rules.platform_thresholds?.voice_music_headroom || "+6.0 dB",
      tiktokMaxDuration: rules.platform_thresholds?.tiktok_max_duration || "60s max",
      reelsMaxDuration: rules.platform_thresholds?.reels_max_duration || "90s max",
      shortsMaxDuration: rules.platform_thresholds?.shorts_max_duration || "60s max",
    };

    const savedCost = rules.cost || {};
    const cost = {
      dailySpendCap:
        savedCost.dailySpendCap
        ?? parseFloat(env.DAILY_BUDGET_USD || rules.budget_guardrails?.daily_spend_cap || "5.00"),
      monthlyBudgetCeiling:
        savedCost.monthlyBudgetCeiling
        ?? parseFloat(rules.budget_guardrails?.monthly_budget_ceiling || "50.00"),
      primaryVisionModel:
        savedCost.primaryVisionModel
        || env.GEMINI_MODEL
        || rules.budget_guardrails?.primary_vision_model
        || DEFAULT_VISION_MODEL,
      transcriptionProvider:
        savedCost.transcriptionProvider
        || rules.budget_guardrails?.transcription_provider
        || "Gemini 3.1 Pro (GEMINI_MODEL_TRANSCRIBE)",
      fallbackPolicy:
        savedCost.fallbackPolicy
        || rules.budget_guardrails?.fallback_policy
        || "Single GEMINI_API_KEY_VIDEO, retried with backoff",
    };

    // P19: the model routing card must show the values the backend really reads, never a
    // stored preference or a hardcoded list. The UI renders these read-only.
    const modelRouting = {
      visionModel: env.GEMINI_MODEL || "Not set (backend default)",
      transcribeModel: env.GEMINI_MODEL_TRANSCRIBE || "Not set (uses the vision model)",
      fallbackPolicy: "Single key, retried with backoff; a 402/429 stops the batch",
      monthlyBudgetEnforced: false,
    };

    return NextResponse.json({ brand, platforms, cost, modelRouting });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json();

    const costError = validateCost(body.cost);
    if (costError) {
      return NextResponse.json({ error: costError }, { status: 400 });
    }

    const rulesPath = getRulesPath();
    const envPath = getEnvPath();

    let diskRules = {};
    try {
      if (fs.existsSync(rulesPath)) {
        diskRules = JSON.parse(fs.readFileSync(rulesPath, "utf-8"));
      }
    } catch (_) {}

    // A partial POST must never blank out sections it did not include.
    const fullRulesObject = { ...diskRules };
    if (body.brand !== undefined) {
      fullRulesObject.brand = { ...(diskRules.brand || {}), ...body.brand };
    }
    if (body.platforms !== undefined) {
      fullRulesObject.platforms = { ...(diskRules.platforms || {}), ...body.platforms };
    }
    if (body.cost !== undefined) {
      fullRulesObject.cost = { ...(diskRules.cost || {}), ...body.cost };
    }

    if (body.brand) {
      fullRulesObject.brand_rules = {
        prohibited_claims: body.brand.prohibitedClaims,
        mandatory_cta: body.brand.mandatoryCta,
        transformation_disclaimer: body.brand.transformationDisclaimer,
      };
    }

    if (body.platforms) {
      const tiktokSec = parseInt(body.platforms.tiktokMaxDuration, 10) || 60;
      const reelsSec = parseInt(body.platforms.reelsMaxDuration, 10) || 90;
      const shortsSec = parseInt(body.platforms.shortsMaxDuration, 10) || 60;

      fullRulesObject.platform_thresholds = {
        hook_window_sec: parseFloat(body.platforms.hookWindowSec) || 3.0,
        min_scene_changes: parseInt(body.platforms.minSceneChanges, 10) || 2,
        target_lufs: body.platforms.targetLufs,
        voice_music_headroom: body.platforms.voiceMusicHeadroom,
        tiktok_max_duration: body.platforms.tiktokMaxDuration,
        reels_max_duration: body.platforms.reelsMaxDuration,
        shorts_max_duration: body.platforms.shortsMaxDuration,
        tiktok: { max_duration_sec: tiktokSec, hook_window_sec: parseFloat(body.platforms.hookWindowSec) || 3.0 },
        instagram: { max_duration_sec: reelsSec, hook_window_sec: parseFloat(body.platforms.hookWindowSec) || 3.0 },
        youtube: { max_duration_sec: shortsSec, hook_window_sec: parseFloat(body.platforms.hookWindowSec) || 3.0 },
      };
    }

    let envUpdates = {};
    if (body.cost) {
      const previousGuardrails = diskRules.budget_guardrails || {};
      fullRulesObject.budget_guardrails = {
        daily_spend_cap:
          body.cost.dailySpendCap !== undefined
            ? body.cost.dailySpendCap
            : previousGuardrails.daily_spend_cap,
        monthly_budget_ceiling:
          body.cost.monthlyBudgetCeiling !== undefined
            ? body.cost.monthlyBudgetCeiling
            : previousGuardrails.monthly_budget_ceiling,
        primary_vision_model:
          body.cost.primaryVisionModel || previousGuardrails.primary_vision_model || DEFAULT_VISION_MODEL,
        transcription_provider:
          body.cost.transcriptionProvider !== undefined
            ? body.cost.transcriptionProvider
            : previousGuardrails.transcription_provider,
        fallback_policy:
          body.cost.fallbackPolicy !== undefined
            ? body.cost.fallbackPolicy
            : previousGuardrails.fallback_policy,
      };

      const nextEnvUpdates = {};
      if (body.cost.dailySpendCap !== undefined) {
        nextEnvUpdates.DAILY_BUDGET_USD = String(body.cost.dailySpendCap);
      }
      if (body.cost.primaryVisionModel) {
        nextEnvUpdates.GEMINI_MODEL = body.cost.primaryVisionModel;
      }
      envUpdates = nextEnvUpdates;
    }

    try {
      const supabase = getServerSupabase();
      const { error: upsertError } = await supabase.from("settings").upsert({
        key: "app_rules",
        value: fullRulesObject,
        description: "Live application QC rules, platform limits, and budget thresholds",
        updated_at: new Date().toISOString(),
      }, { onConflict: "key" });
      if (upsertError) {
        console.error("[Settings POST] Failed saving to Supabase settings:", upsertError.message);
        return NextResponse.json(
          { error: `Could not save settings: ${upsertError.message}` },
          { status: 500 },
        );
      }
    } catch (sbErr) {
      // Missing Supabase env only happens outside Vercel, where the disk copy
      // below is authoritative; report real write failures above.
      console.warn("[Settings POST] Failed saving to Supabase settings:", sbErr.message);
    }

    if (!process.env.VERCEL) {
      if (Object.keys(envUpdates).length) {
        updateEnvFile(envPath, envUpdates);
      }
      try {
        fs.writeFileSync(rulesPath, JSON.stringify(fullRulesObject, null, 2), "utf-8");
      } catch (_) {}
    }

    return NextResponse.json({
      success: true,
      message: "Settings saved in real-time to Supabase and rules config",
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

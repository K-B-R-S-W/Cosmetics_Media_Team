import { NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { getServerSupabase } from "@/lib/supabaseServer";

export const dynamic = "force-dynamic";
export const revalidate = 0;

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

    const cost = rules.cost || {
      dailySpendCap: parseFloat(env.DAILY_BUDGET_USD || rules.budget_guardrails?.daily_spend_cap || "5.00"),
      monthlyBudgetCeiling: parseFloat(rules.budget_guardrails?.monthly_budget_ceiling || "50.00"),
      primaryVisionModel: env.GEMINI_MODEL || rules.budget_guardrails?.primary_vision_model || "gemini-3.1-pro-preview",
      transcriptionProvider:
        rules.budget_guardrails?.transcription_provider ||
        "Gemini 3.1 Pro (GEMINI_MODEL_TRANSCRIBE)",
      fallbackPolicy:
        rules.budget_guardrails?.fallback_policy ||
        "Single GEMINI_API_KEY_VIDEO, retried with backoff",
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
    const rulesPath = getRulesPath();
    const envPath = getEnvPath();

    let diskRules = {};
    try {
      if (fs.existsSync(rulesPath)) {
        diskRules = JSON.parse(fs.readFileSync(rulesPath, "utf-8"));
      }
    } catch (_) {}

    const fullRulesObject = {
      ...diskRules,
      brand: body.brand,
      platforms: body.platforms,
      cost: body.cost,
    };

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

    if (body.cost) {
      fullRulesObject.budget_guardrails = {
        daily_spend_cap: body.cost.dailySpendCap,
        monthly_budget_ceiling: body.cost.monthlyBudgetCeiling,
        primary_vision_model: body.cost.primaryVisionModel || "gemini-3.7-flash",
        transcription_provider: body.cost.transcriptionProvider,
        fallback_policy: body.cost.fallbackPolicy,
      };

      const envUpdates = {};
      if (body.cost.dailySpendCap !== undefined) {
        envUpdates.DAILY_BUDGET_USD = String(body.cost.dailySpendCap);
      }
      if (body.cost.primaryVisionModel) {
        envUpdates.GEMINI_MODEL = body.cost.primaryVisionModel;
      }
      if (!process.env.VERCEL) {
        updateEnvFile(envPath, envUpdates);
      }
    }

    try {
      const supabase = getServerSupabase();
      await supabase.from("settings").upsert({
        key: "app_rules",
        value: fullRulesObject,
        description: "Live application QC rules, platform limits, and budget thresholds",
        updated_at: new Date().toISOString(),
      }, { onConflict: "key" });
    } catch (sbErr) {
      console.warn("[Settings POST] Failed saving to Supabase settings:", sbErr.message);
    }

    if (!process.env.VERCEL) {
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

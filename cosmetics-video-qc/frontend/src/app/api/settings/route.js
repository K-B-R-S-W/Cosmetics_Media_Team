import { BRAND } from "@/lib/brand";
import { NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { getServerSupabase } from "@/lib/supabaseServer";
import { internalError } from "@/lib/apiError";
import { accessFromRequest, can } from "@/lib/access";
import { DEFAULT_DURATION_LIMIT_SEC, DEFAULT_DURATION_LIMIT_TEXT, limitSeconds } from "@/lib/durationLimit";

export const dynamic = "force-dynamic";
export const revalidate = 0;

// The backend's agents/base.py DEFAULT_MODEL. GET and POST must agree so a
// settings round-trip never silently changes the model.
export const DEFAULT_VISION_MODEL = "gemini-3.1-pro-preview";
export const MAX_DAILY_SPEND_CAP = 1000;
const MODEL_NAME_PATTERN = /^[A-Za-z0-9._\/:-]{1,80}$/;
const MAX_TEXT_LENGTH = 2000;

const SECTION_KEYS = Object.freeze({
  brand: ["prohibitedClaims", "mandatoryCta", "transformationDisclaimer"],
  platforms: [
    "hookWindowSec", "minSceneChanges", "targetLufs", "voiceMusicHeadroom",
    "tiktokMaxDuration", "reelsMaxDuration", "shortsMaxDuration", "facebookMaxDuration",
  ],
  cost: ["dailySpendCap", "monthlyBudgetCeiling", "primaryVisionModel", "transcriptionProvider", "fallbackPolicy"],
});

export function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Keep only the keys the Settings page sends. Strings are bounded and cannot
 * contain control characters (they are written to rules JSON and backend/.env).
 */
function sanitizeSection(name, section) {
  if (!isPlainObject(section)) {
    return { error: `${name} must be an object` };
  }
  const allowed = SECTION_KEYS[name];
  const clean = {};
  for (const key of allowed) {
    if (!Object.prototype.hasOwnProperty.call(section, key)) continue;
    const value = section[key];
    if (typeof value === "string") {
      if (value.length > MAX_TEXT_LENGTH) return { error: `${key} must be at most ${MAX_TEXT_LENGTH} characters` };
      if (/[\u0000-\u001f\u007f]/.test(value)) return { error: `${key} must not contain control characters` };
      clean[key] = value;
    } else if (typeof value === "number" && Number.isFinite(value)) {
      clean[key] = value;
    } else {
      return { error: `${key} must be a string or a finite number` };
    }
  }
  return { value: clean };
}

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

function isOriginalCompany() {
  return BRAND.name === "Cosmetics.lk";
}

/**
 * What a save merges onto: this company's saved rules. rules.json is only the starting
 * point for the original company, and only until its first save.
 */
async function loadBaseRules(diskRules) {
  let supabase;
  try {
    supabase = getServerSupabase();
  } catch {
    return { rules: diskRules };
  }
  const { data, error } = await supabase
    .from("settings")
    .select("key, value")
    .eq("key", "app_rules")
    .maybeSingle();
  if (error) return { error };
  if (data?.value && typeof data.value === "object") return { rules: data.value };
  return { rules: isOriginalCompany() ? diskRules : {} };
}

export async function GET(request) {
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
    // rules.json and the built-in wording belong to the original company only.
    const rules = appRules || (isOriginalCompany() ? diskRules : {});
    const original = isOriginalCompany();

    const brand = rules.brand || {
      prohibitedClaims:
        rules.brand_rules?.prohibited_claims ||
        (original ? "cure, permanent cure, 100% cure cystic acne, clinical medicine, instant overnight cure" : ""),
      mandatoryCta:
        rules.brand_rules?.mandatory_cta ||
        `Shop at ${BRAND.domain}, Link in bio, Available in all stores`,
      transformationDisclaimer:
        rules.brand_rules?.transformation_disclaimer ||
        (original ? "Individual results may vary. For external cosmetic use only." : ""),
    };

    const platforms = rules.platforms || {
      hookWindowSec: rules.platform_thresholds?.hook_window_sec ?? 3.0,
      minSceneChanges: rules.platform_thresholds?.min_scene_changes ?? 2,
      targetLufs: rules.platform_thresholds?.target_lufs || "-14.0 LUFS",
      voiceMusicHeadroom: rules.platform_thresholds?.voice_music_headroom || "+6.0 dB",
      tiktokMaxDuration: rules.platform_thresholds?.tiktok_max_duration || DEFAULT_DURATION_LIMIT_TEXT,
      reelsMaxDuration: rules.platform_thresholds?.reels_max_duration || DEFAULT_DURATION_LIMIT_TEXT,
      shortsMaxDuration: rules.platform_thresholds?.shorts_max_duration || DEFAULT_DURATION_LIMIT_TEXT,
      facebookMaxDuration: rules.platform_thresholds?.facebook_max_duration || DEFAULT_DURATION_LIMIT_TEXT,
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

    // Cost & Budget is IT-only; Digital Marketing shares this endpoint for the other tabs.
    if (!can(accessFromRequest(request), "settings_admin")) {
      return NextResponse.json({ brand, platforms });
    }
    return NextResponse.json({ brand, platforms, cost, modelRouting });
  } catch (err) {
    return internalError(err, { route: "settings GET" });
  }
}

export async function POST(request) {
  try {
    const body = await request.json();
    if (!isPlainObject(body)) {
      return NextResponse.json({ error: "Request body must be a JSON object" }, { status: 400 });
    }
    if (body.cost !== undefined && !can(accessFromRequest(request), "settings_admin")) {
      return NextResponse.json({ error: "You do not have access to cost settings" }, { status: 403 });
    }

    const sections = {};
    for (const name of Object.keys(SECTION_KEYS)) {
      if (body[name] === undefined) continue;
      const sanitized = sanitizeSection(name, body[name]);
      if (sanitized.error) {
        return NextResponse.json({ error: sanitized.error }, { status: 400 });
      }
      sections[name] = sanitized.value;
    }

    const costError = validateCost(sections.cost);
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

    const base = await loadBaseRules(diskRules);
    if (base.error) return internalError(base.error, { route: "settings POST read" });
    const baseRules = base.rules;

    // A partial POST must never blank out sections it did not include.
    const fullRulesObject = { ...baseRules };
    if (sections.brand !== undefined) {
      fullRulesObject.brand = { ...(baseRules.brand || {}), ...sections.brand };
    }
    if (sections.platforms !== undefined) {
      fullRulesObject.platforms = { ...(baseRules.platforms || {}), ...sections.platforms };
    }
    if (sections.cost !== undefined) {
      fullRulesObject.cost = { ...(baseRules.cost || {}), ...sections.cost };
    }

    if (sections.brand !== undefined) {
      fullRulesObject.brand_rules = {
        prohibited_claims: fullRulesObject.brand.prohibitedClaims,
        mandatory_cta: fullRulesObject.brand.mandatoryCta,
        transformation_disclaimer: fullRulesObject.brand.transformationDisclaimer,
      };
    }

    if (sections.platforms !== undefined) {
      const platformRules = fullRulesObject.platforms || {};
      const hookWindow = parseFloat(platformRules.hookWindowSec) || 3.0;
      const tiktokSec = limitSeconds(platformRules.tiktokMaxDuration) || DEFAULT_DURATION_LIMIT_SEC;
      const reelsSec = limitSeconds(platformRules.reelsMaxDuration) || DEFAULT_DURATION_LIMIT_SEC;
      const shortsSec = limitSeconds(platformRules.shortsMaxDuration) || DEFAULT_DURATION_LIMIT_SEC;
      const facebookSec = limitSeconds(platformRules.facebookMaxDuration) || DEFAULT_DURATION_LIMIT_SEC;

      fullRulesObject.platform_thresholds = {
        hook_window_sec: hookWindow,
        min_scene_changes: parseInt(platformRules.minSceneChanges, 10) || 2,
        target_lufs: platformRules.targetLufs,
        voice_music_headroom: platformRules.voiceMusicHeadroom,
        tiktok_max_duration: platformRules.tiktokMaxDuration,
        reels_max_duration: platformRules.reelsMaxDuration,
        shorts_max_duration: platformRules.shortsMaxDuration,
        facebook_max_duration: platformRules.facebookMaxDuration,
        tiktok: { max_duration_sec: tiktokSec, hook_window_sec: hookWindow },
        instagram: { max_duration_sec: reelsSec, hook_window_sec: hookWindow },
        youtube: { max_duration_sec: shortsSec, hook_window_sec: hookWindow },
        facebook: { max_duration_sec: facebookSec, hook_window_sec: hookWindow },
      };
    }

    let envUpdates = {};
    if (sections.cost !== undefined) {
      const previousGuardrails = baseRules.budget_guardrails || {};
      const cost = fullRulesObject.cost || {};
      fullRulesObject.budget_guardrails = {
        daily_spend_cap:
          cost.dailySpendCap !== undefined ? cost.dailySpendCap : previousGuardrails.daily_spend_cap,
        monthly_budget_ceiling:
          cost.monthlyBudgetCeiling !== undefined
            ? cost.monthlyBudgetCeiling
            : previousGuardrails.monthly_budget_ceiling,
        primary_vision_model:
          cost.primaryVisionModel || previousGuardrails.primary_vision_model || DEFAULT_VISION_MODEL,
        transcription_provider:
          cost.transcriptionProvider !== undefined
            ? cost.transcriptionProvider
            : previousGuardrails.transcription_provider,
        fallback_policy:
          cost.fallbackPolicy !== undefined
            ? cost.fallbackPolicy
            : previousGuardrails.fallback_policy,
      };

      const nextEnvUpdates = {};
      if (sections.cost.dailySpendCap !== undefined) {
        nextEnvUpdates.DAILY_BUDGET_USD = String(sections.cost.dailySpendCap);
      }
      if (sections.cost.primaryVisionModel) {
        nextEnvUpdates.GEMINI_MODEL = sections.cost.primaryVisionModel;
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
        return internalError(upsertError, { route: "settings POST upsert" });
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
    return internalError(err, { route: "settings POST" });
  }
}

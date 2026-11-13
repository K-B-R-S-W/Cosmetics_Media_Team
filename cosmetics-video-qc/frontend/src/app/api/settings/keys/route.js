import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import fs from "fs";
import path from "path";
import { getServerSupabase } from "@/lib/supabaseServer";
import { authorizeAdminRequest, consumeAdminAuthAttempt } from "@/lib/adminAuth";
import { extractDirtyKeyUpdates, isAllowedKeyName, maskConfiguredKeys, migrateLegacyKeyNames } from "@/lib/settingsKeyPolicy";

export const dynamic = "force-dynamic";
export const revalidate = 0;

function getEnvPath() {
  const candidates = [path.resolve(process.cwd(), "../backend/.env"), path.resolve(process.cwd(), "backend/.env")];
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0];
}

function parseEnv(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const output = {};
  for (const line of fs.readFileSync(filePath, "utf-8").split(/\r?\n/)) {
    const index = line.indexOf("=");
    if (index > 0 && !line.trimStart().startsWith("#")) {
      output[line.slice(0, index).trim()] = line.slice(index + 1).trim().replace(/^['"]|['"]$/g, "");
    }
  }
  return output;
}

async function savedKeys(supabase = getServerSupabase()) {
  const { data, error } = await supabase.from("settings").select("value").eq("key", "__system_api_keys").maybeSingle();
  if (error) throw new Error(`Failed to read key settings: ${error.message}`);
  const saved = data?.value && typeof data.value === "object" ? data.value : {};
  const migrated = migrateLegacyKeyNames(saved);
  if (JSON.stringify(migrated) !== JSON.stringify(saved)) {
    // Persist once so the backend (which reads this row directly) picks up the
    // current names; a migration failure must not hide the configured keys.
    try {
      const { error: migrationError } = await supabase.from("settings").upsert({
        key: "__system_api_keys",
        value: migrated,
        description: "Admin configured API key credentials",
        updated_at: new Date().toISOString(),
      }, { onConflict: "key" });
      if (migrationError) throw migrationError;
    } catch (migrationError) {
      console.warn("[settings/keys] legacy key rename was not persisted:", migrationError.message);
    }
  }
  return migrated;
}

async function authorize(request, local, supabase) {
  return authorizeAdminRequest(request, {
    localEnv: local,
    rateLimit: (attempt) => consumeAdminAuthAttempt(supabase, attempt),
  });
}

function authFailure(auth) {
  const headers = auth.retryAfter ? { "Retry-After": String(auth.retryAfter) } : undefined;
  return NextResponse.json({ error: auth.error, unlocked: false }, { status: auth.status, headers });
}

export async function GET(request) {
  try {
    const local = process.env.VERCEL ? {} : parseEnv(getEnvPath());
    const supabase = getServerSupabase();
    const auth = await authorize(request, local, supabase);
    if (!auth.ok) return authFailure(auth);
    const saved = await savedKeys(supabase);
    return NextResponse.json({ unlocked: true, ...maskConfiguredKeys(saved, process.env, local) });
  } catch (error) {
    return internalError(error, { route: "settings/keys" });
  }
}

export async function POST(request) {
  try {
    const body = await request.json();
    const envPath = getEnvPath();
    const local = process.env.VERCEL ? {} : parseEnv(envPath);
    const supabase = getServerSupabase();
    const auth = await authorize(request, local, supabase);
    if (!auth.ok) return authFailure(auth);

    const updates = extractDirtyKeyUpdates(body);
    if (Object.keys(updates).length === 0) return NextResponse.json({ success: true, updatedKeysCount: 0 });
    const existing = await savedKeys(supabase);
    const { error } = await supabase.from("settings").upsert({
      key: "__system_api_keys", value: { ...existing, ...updates },
      description: "Admin configured API key credentials", updated_at: new Date().toISOString(),
    }, { onConflict: "key" });
    if (error) throw new Error(`Failed to save key settings: ${error.message}`);
    return NextResponse.json({ success: true, updatedKeysCount: Object.keys(updates).length });
  } catch (error) {
    return internalError(error, { route: "settings/keys" });
  }
}

export async function DELETE(request) {
  try {
    const body = await request.json();
    const local = process.env.VERCEL ? {} : parseEnv(getEnvPath());
    const supabase = getServerSupabase();
    const auth = await authorize(request, local, supabase);
    if (!auth.ok) return authFailure(auth);

    const keyName = typeof body.keyName === "string" ? body.keyName : "";
    if (!isAllowedKeyName(keyName) || body.confirmation !== `DELETE ${keyName}`) {
      return NextResponse.json({ error: "Invalid key deletion request" }, { status: 400 });
    }
    const next = { ...(await savedKeys(supabase)) };
    const hasSavedOverride = Object.prototype.hasOwnProperty.call(next, keyName);
    if (!hasSavedOverride && (process.env[keyName] || local[keyName])) {
      return NextResponse.json(
        { error: "Environment-managed keys must be removed from the deployment secret store" },
        { status: 409 },
      );
    }

    delete next[keyName];
    const { error } = await supabase.from("settings").upsert({
      key: "__system_api_keys", value: next,
      description: "Admin configured API key credentials", updated_at: new Date().toISOString(),
    }, { onConflict: "key" });
    if (error) throw new Error("Failed to delete key setting");
    const environmentFallback = Boolean(process.env[keyName] || local[keyName]);
    return NextResponse.json({
      success: true,
      keyName,
      configured: environmentFallback,
      source: environmentFallback ? "environment" : "none",
    });
  } catch (error) {
    return internalError(error, { route: "settings/keys" });
  }
}

import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import fs from "fs";
import path from "path";
import { getServerSupabase } from "@/lib/supabaseServer";
import { authorizeAdminRequest, consumeAdminAuthAttempt } from "@/lib/adminAuth";
import { MASKED_SECRET } from "@/lib/settingsKeyPolicy";
import { classifyYoutubeKeyResponse } from "@/lib/youtubeKeyCheck";

export const dynamic = "force-dynamic";
export const revalidate = 0;

function localEnv() {
  if (process.env.VERCEL) return {};
  const candidates = [path.resolve(process.cwd(), "../backend/.env"), path.resolve(process.cwd(), "backend/.env")];
  const file = candidates.find((candidate) => fs.existsSync(candidate));
  const output = {};
  if (!file) return output;
  for (const line of fs.readFileSync(file, "utf-8").split(/\r?\n/)) {
    const index = line.indexOf("=");
    if (index > 0 && !line.trimStart().startsWith("#")) {
      output[line.slice(0, index).trim()] = line.slice(index + 1).trim().replace(/^['"]|['"]$/g, "");
    }
  }
  return output;
}

/**
 * Admin-only "Test key": one channels.list call (1 quota unit). The key is read from the
 * request when the admin just typed one, otherwise from the saved/env key. It is never
 * echoed back, logged or included in an error.
 */
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const local = localEnv();
    const supabase = getServerSupabase();
    const auth = await authorizeAdminRequest(request, {
      localEnv: local,
      rateLimit: (attempt) => consumeAdminAuthAttempt(supabase, attempt),
    });
    if (!auth.ok) {
      const headers = auth.retryAfter ? { "Retry-After": String(auth.retryAfter) } : undefined;
      return NextResponse.json({ error: auth.error, unlocked: false }, { status: auth.status, headers });
    }

    let key = typeof body.key === "string" ? body.key.trim() : "";
    if (!key || key === MASKED_SECRET) {
      const { data } = await supabase.from("settings").select("value").eq("key", "__system_api_keys").maybeSingle();
      const saved = data?.value && typeof data.value === "object" ? data.value : {};
      key = String(saved.YOUTUBE_API_KEY || process.env.YOUTUBE_API_KEY || local.YOUTUBE_API_KEY || "").trim();
    }
    if (!key) return NextResponse.json(classifyYoutubeKeyResponse({ missing: true }));

    let result;
    try {
      const url = new URL("https://www.googleapis.com/youtube/v3/channels");
      url.searchParams.set("part", "id");
      url.searchParams.set("forHandle", "@YouTube");
      url.searchParams.set("key", key);
      const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(15000) });
      const payload = await response.json().catch(() => ({}));
      result = classifyYoutubeKeyResponse({ status: response.status, payload });
    } catch {
      result = classifyYoutubeKeyResponse({ network: true });
    }
    return NextResponse.json(result);
  } catch (error) {
    return internalError(error, { route: "settings/keys/test-youtube" });
  }
}

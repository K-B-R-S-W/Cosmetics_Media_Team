import { NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { getServerSupabase } from "@/lib/supabaseServer";
import { createSupabaseCompetitorStore, firstInvalidCompetitorLink } from "@/lib/competitorStore";

export const dynamic = "force-dynamic";
export const revalidate = 0;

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

function updateEnvFile(filePath, updates) {
  try {
    let content = "";
    if (fs.existsSync(filePath)) {
      content = fs.readFileSync(filePath, "utf-8");
    }

    const lines = content.split(/\r?\n/);
    const matchedKeys = new Set();

    const newLines = lines.map((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) return line;
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx !== -1) {
        const key = trimmed.slice(0, eqIdx).trim();
        if (key in updates) {
          matchedKeys.add(key);
          return `${key}=${updates[key]}`;
        }
      }
      return line;
    });

    for (const [k, v] of Object.entries(updates)) {
      if (!matchedKeys.has(k)) {
        newLines.push(`${k}=${v}`);
      }
    }

    fs.writeFileSync(filePath, newLines.join("\n"), "utf-8");
  } catch (_) {}
}

export async function GET() {
  try {
    const supabase = getServerSupabase();
    const [{ data: rows, error }, { data: fbSetting }] = await Promise.all([
      supabase.from("competitors").select("*").order("name"),
      supabase.from("settings").select("value").eq("key", "facebook_urls").maybeSingle(),
    ]);

    if (error) {
      throw new Error(`Failed to query competitors: ${error.message}`);
    }

    const fbFallback = (fbSetting && fbSetting.value && typeof fbSetting.value === "object")
      ? fbSetting.value
      : {};

    const brands = {};
    for (const r of rows || []) {
      const name = r.name;
      const link = r.profile_url || r.handle || "";
      if (!brands[name]) {
        brands[name] = {
          id: r.id,
          name,
          instagram_handle: "",
          tiktok_handle: "",
          facebook_url: r.platform === "facebook" ? link : (r.facebook_url || fbFallback[name] || ""),
          // P6 STEP 1d: optional YouTube channel link (empty by default).
          youtube_url: r.platform === "youtube" ? link : "",
          // P4.1 STEP 2: the saved, validated link and when a scrape last proved it.
          profile_url: link,
          // P5 STEP 1: the brand's own website, separate from the platform link.
          website_domain: r.website_domain || "",
          alternate_domains: Array.isArray(r.alternate_domains) ? r.alternate_domains : [],
          // P5.2 STEP 1: the optional extra TikTok search keywords (empty by default).
          search_keywords: Array.isArray(r.search_keywords) ? r.search_keywords : [],
          verified_at: r.verified_at || null,
          active: r.is_active ? 1 : 0,
        };
      }
      if (r.website_domain && !brands[name].website_domain) {
        brands[name].website_domain = r.website_domain;
      }
      if (Array.isArray(r.alternate_domains) && r.alternate_domains.length && !brands[name].alternate_domains.length) {
        brands[name].alternate_domains = r.alternate_domains;
      }
      if (Array.isArray(r.search_keywords) && r.search_keywords.length && !brands[name].search_keywords.length) {
        brands[name].search_keywords = r.search_keywords;
      }
      if (r.platform === "instagram") {
        brands[name].instagram_handle = link;
      } else if (r.platform === "tiktok") {
        brands[name].tiktok_handle = link;
      } else if (r.platform === "facebook") {
        brands[name].facebook_url = link;
      } else if (r.platform === "youtube") {
        brands[name].youtube_url = link;
      }
      if (!brands[name].facebook_url) {
        brands[name].facebook_url = r.facebook_url || fbFallback[name] || "";
      }
      if (r.verified_at && !brands[name].verified_at) {
        brands[name].verified_at = r.verified_at;
      }
      if (!r.is_active) {
        brands[name].active = 0;
      }
    }

    return NextResponse.json(Object.values(brands));
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const competitors = await request.json();
    if (!Array.isArray(competitors)) {
      return NextResponse.json({ error: "Expected an array of competitor objects" }, { status: 400 });
    }

    // P4.4: upsert-only. Removing a row is the explicit DELETE route; posting a
    // stale page must never delete rows that were added elsewhere.
    // P4.1 STEP 2: a link for the wrong platform is a 400, not a 500.
    const invalid = firstInvalidCompetitorLink(competitors);
    if (invalid) {
      return NextResponse.json(
        { error: `${invalid.name}: ${invalid.message}`, field: invalid.field, platform: invalid.platform },
        { status: 400 },
      );
    }
    const store = createSupabaseCompetitorStore(getServerSupabase());
    const result = await store.save(competitors);

    let syncedEnv = false;
    if (!process.env.VERCEL) {
      try {
        updateEnvFile(getEnvPath(), {
          COMPETITOR_ACCOUNTS_INSTAGRAM: result.activeIg.join(","),
          COMPETITOR_ACCOUNTS_TIKTOK: result.activeTt.join(","),
          COMPETITOR_ACCOUNTS_FACEBOOK: result.activeFb.join(","),
        });
        syncedEnv = true;
      } catch (_) {}
    }

    return NextResponse.json({
      success: true,
      saved: result.saved,
      synced_env: syncedEnv,
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}


import { NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { getServerSupabase } from "@/lib/supabaseServer";

export const dynamic = "force-dynamic";
export const revalidate = 0;

function normalizeInstagramUrl(raw) {
  if (!raw) return "";
  const cleaned = raw.trim().replace(/\/+$/, "");
  if (!cleaned) return "";
  const m = cleaned.match(/instagram\.com\/@?([^/?]+)/i);
  const handle = m ? m[1].replace(/^@/, "") : cleaned.replace(/^@/, "");
  if (!handle) return "";
  return `https://www.instagram.com/${handle}`;
}

function normalizeTikTokUrl(raw) {
  if (!raw) return "";
  const cleaned = raw.trim().replace(/\/+$/, "");
  if (!cleaned) return "";
  const m = cleaned.match(/tiktok\.com\/@?([^/?]+)/i);
  const handle = m ? m[1].replace(/^@/, "") : cleaned.replace(/^@/, "");
  if (!handle) return "";
  return `https://www.tiktok.com/@${handle}`;
}

function normalizeFacebookUrl(raw) {
  if (!raw) return "";
  const cleaned = raw.trim().replace(/\/+$/, "");
  if (!cleaned) return "";
  if (cleaned.startsWith("http://") || cleaned.startsWith("https://")) return cleaned;
  if (cleaned.startsWith("facebook.com/") || cleaned.startsWith("www.facebook.com/")) return `https://${cleaned}`;
  const m = cleaned.match(/(?:facebook\.com)\/([^/?]+)/i);
  if (m) return `https://facebook.com/${m[1]}`;
  return `https://facebook.com/${cleaned}`;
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
      if (!brands[name]) {
        brands[name] = {
          id: r.id,
          name,
          instagram_handle: "",
          tiktok_handle: "",
          facebook_url: r.facebook_url || fbFallback[name] || "",
          active: r.is_active ? 1 : 0,
        };
      }
      if (r.platform === "instagram") {
        brands[name].instagram_handle = r.handle || "";
      } else if (r.platform === "tiktok") {
        brands[name].tiktok_handle = r.handle || "";
      } else if (r.platform === "facebook") {
        brands[name].facebook_url = r.handle || "";
      }
      if (!brands[name].facebook_url) {
        brands[name].facebook_url = r.facebook_url || fbFallback[name] || "";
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

    const supabase = getServerSupabase();

    const { data: existingRows } = await supabase
      .from("competitors")
      .select("id, name, platform, handle");

    const existingHandles = new Map();
    for (const r of existingRows || []) {
      existingHandles.set(`${r.platform}:${r.handle}`, r.id);
    }

    const activeIg = [];
    const activeTt = [];
    const upsertRecords = [];
    const keepKeys = new Set();
    const facebookUrlMap = new Map();

    for (const c of competitors) {
      const name = (c.name || "").trim();
      if (!name) continue;

      const isActive = Boolean(c.active ?? 1);
      const ig = normalizeInstagramUrl(c.instagram_handle);
      const tt = normalizeTikTokUrl(c.tiktok_handle);
      const fb = normalizeFacebookUrl(c.facebook_url);

      if (fb) {
        facebookUrlMap.set(name, fb);
      }

      if (ig) {
        upsertRecords.push({ name, platform: "instagram", handle: ig, is_active: isActive });
        keepKeys.add(`instagram:${ig}`);
        if (isActive) activeIg.push(ig);
      }

      if (tt) {
        upsertRecords.push({ name, platform: "tiktok", handle: tt, is_active: isActive });
        keepKeys.add(`tiktok:${tt}`);
        if (isActive) activeTt.push(tt);
      }

      if (fb) {
        upsertRecords.push({
          name,
          platform: "facebook",
          handle: fb,
          is_active: isActive,
        });
        keepKeys.add(`facebook:${fb}`);
      }
    }

    if (upsertRecords.length > 0) {
      const { error: upsertErr } = await supabase
        .from("competitors")
        .upsert(upsertRecords, { onConflict: "platform,handle" });

      if (upsertErr) {
        throw new Error(`Failed to upsert competitors: ${upsertErr.message}`);
      }
    }

    if (facebookUrlMap.size > 0) {
      for (const [name, fb] of facebookUrlMap.entries()) {
        try {
          await supabase
            .from("competitors")
            .update({ facebook_url: fb })
            .eq("name", name);
        } catch (_) {}
      }

      try {
        const fbObj = Object.fromEntries(facebookUrlMap.entries());
        await supabase
          .from("settings")
          .upsert(
            { key: "facebook_urls", value: fbObj },
            { onConflict: "key" }
          );
      } catch (_) {}
    }

    const deleteIds = [];
    for (const [key, id] of existingHandles.entries()) {
      if (!keepKeys.has(key)) {
        deleteIds.push(id);
      }
    }

    if (deleteIds.length > 0) {
      await supabase.from("competitors").delete().in("id", deleteIds);
    }

    if (!process.env.VERCEL) {
      try {
        const envPath = getEnvPath();
        const activeFb = competitors
          .filter(c => c.active && c.facebook_url)
          .map(c => normalizeFacebookUrl(c.facebook_url))
          .filter(Boolean);
        updateEnvFile(envPath, {
          COMPETITOR_ACCOUNTS_INSTAGRAM: activeIg.join(","),
          COMPETITOR_ACCOUNTS_TIKTOK: activeTt.join(","),
          COMPETITOR_ACCOUNTS_FACEBOOK: activeFb.join(","),
        });
      } catch (_) {}
    }

    return NextResponse.json({
      success: true,
      saved: competitors.length,
      synced_env: true,
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

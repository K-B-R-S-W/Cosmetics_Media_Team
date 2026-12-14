import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { getServerSupabase } from "@/lib/supabaseServer";
import { getSong, updateSongSettings } from "@/lib/trends/musicDb.js";
import { isReelOnly, isSoundType, validateClip } from "@/lib/trends/music.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Save a song's clip window (seconds into the YouTube video) and/or its type
 * (background | start | end). Free and instant: it only writes our own row.
 * Body: { videoId, startSec?, endSec?, soundType? }. Send startSec and endSec as null to clear the clip.
 */
export async function POST(request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const body = await request.json().catch(() => ({}));
    const videoId = String(body.videoId || "").trim();
    if (!videoId) return NextResponse.json({ error: "videoId is required" }, { status: 400 });

    const settings = {};
    if ("startSec" in body || "endSec" in body) {
      if (isReelOnly({ video_id: videoId })) {
        return NextResponse.json({ error: "A clip only applies to songs that play on YouTube" }, { status: 400 });
      }
      const clip = validateClip(body.startSec ?? null, body.endSec ?? null);
      if (!clip.ok) return NextResponse.json({ error: clip.error }, { status: 400 });
      settings.clipStartSec = clip.startSec;
      settings.clipEndSec = clip.endSec;
    }
    if ("soundType" in body) {
      if (body.soundType !== null && !isSoundType(body.soundType)) {
        return NextResponse.json({ error: "soundType must be background, start or end" }, { status: 400 });
      }
      settings.soundType = body.soundType;
    }
    if (Object.keys(settings).length === 0) {
      return NextResponse.json({ error: "Nothing to save" }, { status: 400 });
    }

    const supabase = getServerSupabase();
    if (!(await getSong(supabase, videoId))) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    const item = await updateSongSettings(supabase, videoId, settings);
    return NextResponse.json({ item, note: "Saved." });
  } catch (error) {
    return internalError(error, { route: "trends/music/settings" });
  }
}

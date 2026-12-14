import { NextResponse } from "next/server";

import { internalError } from "@/lib/apiError";
import { onDemandWorkerActive } from "@/lib/onDemandWorker";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { getServerSupabase } from "@/lib/supabaseServer";
import { listCategories, listItems, updateItem } from "@/lib/trends/items.js";
import { countShortlistedSongs } from "@/lib/trends/musicDb.js";
import { withCoverUrls, withCoverUrl } from "@/lib/trends/covers.js";
import { normalizeNote } from "@/lib/trends/format.js";
import { FORMAT_TAGS } from "@/lib/trends/constants.js";
import { trendsWorkerEnabled } from "@/lib/trends/jobs.js";
import { rewakeStaleTrendVideoSaves } from "@/lib/trends/staleWake.js";
import { presignGet } from "@/lib/s3Server";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const ALLOWED_STATUS = new Set(["new", "shortlisted", "hidden"]);
const ALLOWED_TAGS = new Set(FORMAT_TAGS.map((tag) => tag.id));

/**
 * Every response that returns items runs through this.
 *
 * `trend_items` stores `cover_key` only, so the URL has to be signed on the way
 * out. One pass for the whole list; a storage tier that is missing or a key that
 * fails to sign leaves `cover_url` null rather than failing the request.
 */
const COVERS = { presign: (key, ttl) => presignGet(key, ttl) };

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const status = searchParams.get("status");
    const supabase = getServerSupabase();
    const rows = await listItems(supabase, {
      status: ALLOWED_STATUS.has(String(status || "")) ? status : undefined,
      limit: Number(searchParams.get("limit")) || 500,
    });
    // A video save is also woken only once, at shortlist/retry time. If that
    // Fly start failed, the card stays "Saving..." for ever. Only the rows the
    // page is actually waiting on are considered, and every failure is swallowed.
    const savingIds = rows
      .filter((row) => String(row.video_status || "") === "saving")
      .map((row) => row.video_id);
    if (savingIds.length) {
      await rewakeStaleTrendVideoSaves({
        supabase,
        videoIds: savingIds,
        enabled: trendsWorkerEnabled() && onDemandWorkerActive(process.env),
      });
    }
    const items = await withCoverUrls(rows, COVERS);
    // Best effort: the grid works without categories (the chips just fall back to the
    // slug), so a missing table must not fail the whole read.
    const categories = await listCategories(supabase).catch(() => []);
    // The page reads workerEnabled to disable scan/shortlist/retry with a plain
    // message instead of offering an action this deployment cannot run yet.
    // Songs live in their own table; the Shortlist badge needs only their count.
    const musicShortlisted = await countShortlistedSongs(supabase).catch(() => 0);
    return NextResponse.json({
      items,
      categories,
      workerEnabled: trendsWorkerEnabled(),
      musicShortlisted,
    });
  } catch (error) {
    return internalError(error, { route: "trends/items" });
  }
}

/**
 * Update one item's presentation state: Shortlist, Hide, note or format tag.
 * Never touches metrics or the scan data.
 */
export async function PATCH(request) {
  try {
    const user = await getCurrentUser();
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const body = await request.json().catch(() => ({}));
    const videoId = String(body.videoId || "").trim();
    if (!videoId) return NextResponse.json({ error: "videoId is required" }, { status: 400 });

    const patch = {};
    if (body.status !== undefined) {
      const status = String(body.status || "");
      if (!ALLOWED_STATUS.has(status)) {
        return NextResponse.json({ error: "Invalid status" }, { status: 400 });
      }
      patch.status = status;
    }
    if (body.note !== undefined) patch.note = normalizeNote(body.note) || null;
    if (body.formatTag !== undefined) {
      const tag = body.formatTag === null || body.formatTag === "" ? null : String(body.formatTag);
      if (tag !== null && !ALLOWED_TAGS.has(tag)) {
        return NextResponse.json({ error: "Invalid format tag" }, { status: 400 });
      }
      patch.format_tag = tag;
    }
    if (Object.keys(patch).length === 0) {
      return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
    }

    const supabase = getServerSupabase();
    const row = await updateItem(supabase, videoId, patch);
    if (!row) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ item: await withCoverUrl(row, COVERS) });
  } catch (error) {
    return internalError(error, { route: "trends/items" });
  }
}

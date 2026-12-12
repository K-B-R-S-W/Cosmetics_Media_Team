import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const MISSING_TABLE = "Hiding posts needs migration 066 (post_growth_hidden) to be applied";

function isMissingTable(error) {
  const text = `${error?.code || ""} ${error?.message || ""}`;
  return /42P01|PGRST205|post_growth_hidden/i.test(text);
}

/**
 * Hide a post from the Dashboard Post Growth list. Non-destructive: it only writes or
 * removes a marker row in `post_growth_hidden`. The post, its snapshots and its
 * watchlist entry are never touched, and nothing is deleted from the data tables.
 *
 * GET            -> { hidden: [{ postId, hiddenAt }], count }
 * POST { postId, hide: true|false } -> { postId, hidden }
 */
export async function GET() {
  try {
    const supabase = getServerSupabase();
    const { data, error } = await supabase
      .from("post_growth_hidden")
      .select("post_id,hidden_at")
      .order("hidden_at", { ascending: false })
      .limit(500);
    if (error) {
      if (isMissingTable(error)) return NextResponse.json({ hidden: [], count: 0, available: false });
      throw new Error(error.message);
    }
    const hidden = (data || []).map((row) => ({ postId: String(row.post_id), hiddenAt: row.hidden_at }));
    return NextResponse.json({ hidden, count: hidden.length, available: true });
  } catch (error) {
    return internalError(error, { route: "dashboard/growth/hide" });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const postId = body.postId ? String(body.postId) : "";
    const hide = body.hide !== false;
    if (!postId) return NextResponse.json({ error: "A post id is required" }, { status: 400 });
    const supabase = getServerSupabase();

    const { error } = hide
      ? await supabase
        .from("post_growth_hidden")
        .upsert({ post_id: postId }, { onConflict: "post_id", ignoreDuplicates: true })
      : await supabase.from("post_growth_hidden").delete().eq("post_id", postId);
    if (error) {
      if (isMissingTable(error)) return NextResponse.json({ error: MISSING_TABLE }, { status: 503 });
      throw new Error(error.message);
    }
    return NextResponse.json({ postId, hidden: hide });
  } catch (error) {
    return internalError(error, { route: "dashboard/growth/hide" });
  }
}

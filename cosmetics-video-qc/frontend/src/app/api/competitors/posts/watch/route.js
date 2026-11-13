import { NextResponse } from "next/server";
import { internalError } from "@/lib/apiError";
import { getServerSupabase } from "@/lib/supabaseServer";

export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * P13 — "Track growth" on an organic card: add or remove one post from the watchlist.
 *
 * The watchlist is what the manual refresh re-reads, so this only writes one row. It never
 * starts a scan and never touches the post's counts.
 */
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const postId = searchParams.get("postId");
    const supabase = getServerSupabase();
    if (!postId) {
      const { data, count, error } = await supabase
        .from("post_watchlist")
        .select("post_id,added_at,preferred", { count: "exact" })
        .order("added_at", { ascending: false })
        .limit(500);
      if (error) throw new Error(error.message);
      return NextResponse.json({ tracked: data || [], count: count || 0 });
    }
    const { data, error } = await supabase
      .from("post_watchlist")
      .select("post_id")
      .eq("post_id", postId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return NextResponse.json({ postId, tracked: Boolean(data) });
  } catch (error) {
    return internalError(error, { route: "competitors/posts/watch" });
  }
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const postId = body.postId ? String(body.postId) : "";
    const track = body.track !== false;
    if (!postId) return NextResponse.json({ error: "A post id is required" }, { status: 400 });
    const supabase = getServerSupabase();

    if (!track) {
      const { error } = await supabase.from("post_watchlist").delete().eq("post_id", postId);
      if (error) throw new Error(error.message);
      return NextResponse.json({ postId, tracked: false });
    }

    const { error } = await supabase
      .from("post_watchlist")
      .upsert({ post_id: postId }, { onConflict: "post_id", ignoreDuplicates: true });
    if (error) throw new Error(error.message);
    return NextResponse.json({ postId, tracked: true });
  } catch (error) {
    return internalError(error, { route: "competitors/posts/watch" });
  }
}

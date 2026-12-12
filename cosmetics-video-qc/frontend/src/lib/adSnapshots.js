/**
 * Snapshot reads for the Ads tab.
 *
 * Every capture adds one `competitor_ad_snapshots` row per kept ad, so a chunk of ads can
 * hold more rows than PostgREST returns in one response (1000 by default). Small id chunks
 * plus paging keep a busy brand from being silently truncated.
 */
export const SNAPSHOT_ID_CHUNK = 25;
export const SNAPSHOT_PAGE_SIZE = 1000;
export const SNAPSHOT_MAX_PAGES = 20;

/** Every snapshot row of one chunk of ad ids, newest capture first, across all pages. */
export async function pagedSnapshotChunk(supabase, chunk, pageSize = SNAPSHOT_PAGE_SIZE) {
  const rows = [];
  for (let page = 0; page < SNAPSHOT_MAX_PAGES; page += 1) {
    const from = page * pageSize;
    const result = await supabase
      .from("competitor_ad_snapshots")
      .select("ad_id,capture_id,captured_at,ads_per_competitor")
      .in("ad_id", chunk)
      .order("captured_at", { ascending: false })
      .range(from, from + pageSize - 1);
    if (result?.error) return { data: [], error: result.error };
    const data = result?.data || [];
    rows.push(...data);
    if (data.length < pageSize) break;
  }
  return { data: rows, error: null };
}

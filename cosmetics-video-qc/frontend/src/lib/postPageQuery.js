import { paginatePosts, sortPosts } from "./postOrdering.js";

/**
 * Sort keys only. Full card columns are read for the returned page by the route.
 * The bucket queries keep every documented ordering rule:
 *   - effective date = posted_at, then post_date, then "no date" last;
 *   - likes/views descending with nulls last, then effective date desc;
 *   - id ascending as the final stable tie-break.
 */
export const POST_SORT_COLUMNS = "id, platform, competitor_name, posted_at, post_date, content_type, likes, views, comments, shares";

const BUCKETS = [
  { name: "posted", apply: (query) => query.not("posted_at", "is", null) },
  { name: "post_date", apply: (query) => query.is("posted_at", null).not("post_date", "is", null) },
  { name: "none", apply: (query) => query.is("posted_at", null).is("post_date", null) },
];

function applyBaseFilters(query, { platform, contentType }) {
  let filtered = query;
  if (platform && platform !== "all") filtered = filtered.eq("platform", platform);
  if (contentType && contentType !== "all") filtered = filtered.eq("content_type", contentType);
  return filtered;
}

function orderBucket(query, sort, bucket) {
  if (sort === "newest" || sort === "oldest") {
    const ascending = sort === "oldest";
    if (bucket === "posted") {
      return query
        .order("posted_at", { ascending, nullsFirst: false })
        .order("id", { ascending: true });
    }
    if (bucket === "post_date") {
      return query
        .order("post_date", { ascending, nullsFirst: false })
        .order("id", { ascending: true });
    }
    return query.order("id", { ascending: true });
  }

  const column = sort === "views" ? "views" : "likes";
  let ordered = query.order(column, { ascending: false, nullsFirst: false });
  if (bucket === "posted") {
    ordered = ordered.order("posted_at", { ascending: false, nullsFirst: false });
  } else if (bucket === "post_date") {
    ordered = ordered.order("post_date", { ascending: false, nullsFirst: false });
  }
  return ordered.order("id", { ascending: true });
}

async function selectBucket(supabase, options, bucket) {
  const limit = options.offset + options.limit;
  let query = supabase.from("competitor_posts").select(POST_SORT_COLUMNS);
  query = applyBaseFilters(query, options);
  query = bucket.apply(query);
  query = orderBucket(query, options.sort, bucket.name);
  const { data, error } = await query.range(0, Math.max(0, limit - 1));
  if (error) throw new Error(`Failed to query competitor posts: ${error.message}`);
  return data || [];
}

async function countFiltered(supabase, options) {
  let query = supabase
    .from("competitor_posts")
    .select("id", { count: "exact", head: true });
  query = applyBaseFilters(query, options);
  const { count, error } = await query;
  if (error) throw new Error(`Failed to count competitor posts: ${error.message}`);
  return count || 0;
}

/**
 * Fetch only the ordered page from Postgres. The top (offset + limit) rows of
 * each effective-date bucket are sufficient to produce the global top page:
 * a row beyond that many rows in its own bucket cannot enter the global page.
 *
 * Fallbacks keep the exact old behaviour for the cases the bucket trick cannot
 * express in PostgREST: engagement (a computed ratio), unclassified (NULL or
 * empty content_type), and own/competitor scope (a JS-normalised name set).
 */
export async function fetchOrderedPostPage(supabase, options) {
  const {
    platform = "all",
    sort = "newest",
    limit = 50,
    offset = 0,
    contentType = "all",
    scope = "all",
    totalWhenUnfiltered = 0,
  } = options;

  if (sort === "engagement" || contentType === "unclassified" || scope !== "all") {
    return { mode: "fallback" };
  }

  const [posted, dated, undated, filteredTotal] = await Promise.all([
    ...BUCKETS.map((bucket) => selectBucket(supabase, { platform, sort, limit, offset, contentType }, bucket)),
    contentType === "all" ? Promise.resolve(totalWhenUnfiltered) : countFiltered(supabase, { platform, contentType }),
  ]);

  const ordered = sortPosts([...posted, ...dated, ...undated], sort);
  const page = paginatePosts(ordered, { offset, limit });
  return {
    mode: "db",
    rows: page.rows,
    total: filteredTotal,
    offset: page.offset,
    limit: page.limit,
  };
}

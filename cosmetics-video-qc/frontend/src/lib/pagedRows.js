/**
 * Read every row of a query, one page at a time.
 *
 * The Supabase API returns at most 1000 rows per request whatever .limit() says, so a single
 * query silently drops the rest. `makeQuery` must return a fresh query with a STABLE order
 * (add the id as a last tie-breaker) so pages never overlap or skip rows.
 */
export const PAGE_SIZE = 1000;
export const MAX_PAGED_ROWS = 20000;

export async function pagedRows(makeQuery, { pageSize = PAGE_SIZE, maxRows = MAX_PAGED_ROWS } = {}) {
  const rows = [];
  for (let from = 0; from < maxRows; from += pageSize) {
    const { data, error } = await makeQuery().range(from, from + pageSize - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data || []));
    if ((data || []).length < pageSize) break;
  }
  return rows;
}

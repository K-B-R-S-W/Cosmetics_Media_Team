/**
 * PostgREST puts every `.in(...)` value in the URL. A 1000-UUID list is ~40 KB,
 * which PostgREST rejects with 400 (and some proxies cut the request first), so
 * large id lists are split into small queries. Chunks run with limited
 * concurrency and their results are reassembled in the original order.
 */
export const IN_QUERY_CHUNK_SIZE = 100;
export const IN_QUERY_CONCURRENCY = 4;

export function chunkValues(values = [], size = IN_QUERY_CHUNK_SIZE) {
  const list = Array.isArray(values) ? values : [];
  const width = Number.isInteger(size) && size > 0 ? size : IN_QUERY_CHUNK_SIZE;
  const chunks = [];
  for (let index = 0; index < list.length; index += width) {
    chunks.push(list.slice(index, index + width));
  }
  return chunks;
}

export async function mapChunksInOrder(
  values,
  mapper,
  { size = IN_QUERY_CHUNK_SIZE, concurrency = IN_QUERY_CONCURRENCY } = {},
) {
  const chunks = chunkValues(values, size);
  const results = new Array(chunks.length);
  let next = 0;
  const workerCount = Math.max(1, Math.min(concurrency, chunks.length));

  async function worker() {
    while (next < chunks.length) {
      const index = next;
      next += 1;
      results[index] = await mapper(chunks[index], index);
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

/** Select `column in (chunk)` for every chunk, returning rows in chunk order. */
export async function selectInChunks(
  supabase,
  { table, columns, column = "id", values = [], size = IN_QUERY_CHUNK_SIZE, concurrency = IN_QUERY_CONCURRENCY },
) {
  const results = await mapChunksInOrder(
    values,
    (chunk) => supabase.from(table).select(columns).in(column, chunk),
    { size, concurrency },
  );
  const data = [];
  for (const result of results) {
    if (result?.error) return { data: [], error: result.error };
    data.push(...(result?.data || []));
  }
  return { data, error: null };
}

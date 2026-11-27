// Product Intel data version and snapshot write-through.
//
// data_version is the change token every KPI input feeds into: the newest scan
// finish, the newest match/review write, and the newest alias or exclusion rule
// edit. It is computed with four headers-only reads, no table scan.
//
// The snapshot stores what this API computed. The JavaScript here owns the KPI
// logic; nothing is recomputed in Python or SQL.

import { createHash } from "node:crypto";

import { buildOverview } from "./data.js";
import { toCompactPayload } from "./priceRows.js";

const VERSION_QUERIES = [
  { table: "product_intel_store_scans", column: "finished_at" },
  { table: "product_intel_matches", column: "updated_at" },
  { table: "product_intel_review_decisions", column: "created_at" },
  { table: "product_intel_exclusion_rules", column: "updated_at" },
  { table: "product_intel_brand_aliases", column: "updated_at" },
];

/**
 * Cheap change token. Four small indexed reads: newest value per input.
 * A tie between two tables is impossible to miss because every input
 * contributes its own timestamp to the hash.
 */
export async function computeDataVersion(supabase) {
  const [results, epochResult] = await Promise.all([
    Promise.all(
      VERSION_QUERIES.map((item) =>
        supabase
          .from(item.table)
          .select(item.column)
          .order(item.column, { ascending: false })
          .limit(1),
      ),
    ),
    supabase.from("product_intel_data_epoch").select("epoch").eq("id", 1).limit(1),
  ]);
  if (epochResult.error) throw epochResult.error;
  const parts = results.map((result, index) => {
    if (result.error) throw result.error;
    return result.data?.[0]?.[VERSION_QUERIES[index].column] || "";
  });
  // The epoch catches writes that change no timestamp: deletes, rewrites and
  // terminal scan states with identical finish times.
  parts.push(`epoch:${epochResult.data?.[0]?.epoch ?? 0}`);
  return createHash("sha1").update(parts.join("|")).digest("hex").slice(0, 16);
}

// `prices_rows` lives in its own table (migration 043) so the 040 kind CHECK
// stays untouched.
const PRICE_SNAPSHOT_KIND = "prices_rows";
const PRICE_TABLE = "product_intel_price_snapshots";

/**
 * Bumped whenever the SHAPE of a snapshot payload changes.
 *
 * A snapshot is only reused when its data_version matches; that catches data
 * changes but not code changes. Without this a payload written by older code
 * would be served to newer code, which is how the Overview banner once read
 * "Based on 0 of 0 stores" while the live data was fine. A stored payload whose
 * version is not exactly this number is recomputed, never shown.
 */
export const SNAPSHOT_SCHEMA_VERSION = 2;

export async function getSnapshot(supabase, kind, trustMode) {
  if (kind === PRICE_SNAPSHOT_KIND) {
    const { data, error } = await supabase
      .from(PRICE_TABLE)
      .select("data_version,payload,computed_at")
      .eq("trust_mode", trustMode)
      .limit(1);
    if (error) return null;
    return data?.[0] || null;
  }
  const { data, error } = await supabase
    .from("product_intel_snapshots")
    .select("data_version,payload,computed_at")
    .eq("kind", kind)
    .eq("trust_mode", trustMode)
    .limit(1);
  if (error) return null;
  return data?.[0] || null;
}

/**
 * Is this stored payload from the same schema version as the running code?
 * The version lives inside the payload, so both snapshot tables and every kind
 * get the guard without a migration.
 */
export function isCurrentSchema(payload) {
  return Boolean(payload) && payload.schema_version === SNAPSHOT_SCHEMA_VERSION;
}

/** Stamp the schema version into a payload before it is stored. */
export function withSchemaVersion(payload) {
  return { ...payload, schema_version: SNAPSHOT_SCHEMA_VERSION };
}

export async function writeSnapshot(supabase, kind, trustMode, dataVersion, payload) {
  const now = new Date().toISOString();
  const stamped = withSchemaVersion(payload);
  if (kind === PRICE_SNAPSHOT_KIND) {
    const { error } = await supabase.from(PRICE_TABLE).upsert(
      {
        trust_mode: trustMode,
        data_version: dataVersion,
        payload: stamped,
        computed_at: now,
        updated_at: now,
      },
      { onConflict: "trust_mode" },
    );
    if (error) throw error;
    return;
  }
  const { error } = await supabase.from("product_intel_snapshots").upsert(
    {
      kind,
      trust_mode: trustMode,
      data_version: dataVersion,
      payload: stamped,
      computed_at: now,
      updated_at: now,
    },
    { onConflict: "kind,trust_mode" },
  );
  if (error) throw error;
}

/**
 * Lazy write-through.
 *
 * Returns the stored payload when its version matches AND it was written by the
 * current schema, otherwise computes with `compute()`, tries to store it, and
 * returns it regardless of whether the write worked. A snapshot failure never
 * breaks the response.
 */
export async function readThroughSnapshot(
  supabase,
  { kind, trustMode, dataVersion, compute },
) {
  const stored = await getSnapshot(supabase, kind, trustMode);
  if (
    stored &&
    stored.data_version === dataVersion &&
    isCurrentSchema(stored.payload)
  ) {
    return {
      payload: stored.payload,
      source: "snapshot",
      computed_at: stored.computed_at,
    };
  }
  const payload = await compute();
  try {
    await writeSnapshot(supabase, kind, trustMode, dataVersion, payload);
  } catch {
    // Fall back silently: the live payload is already correct.
  }
  return { payload, source: "live", computed_at: new Date().toISOString() };
}

/** The overview payload, computed exactly the way the route already did. */
export function computeOverviewPayload({
  ownProducts,
  ownVariants,
  matches,
  offers,
  stores,
  storeHealth,
  events,
  exclusionReasons,
  trustMode,
}) {
  return buildOverview({
    ownProducts,
    ownVariants,
    matches,
    offers,
    stores,
    storeHealth,
    events,
    exclusionReasons,
    trustMode,
  });
}

/**
 * The `prices_rows` payload: the Price Comparison rows in column form (one
 * value array per row), plus filter options. Built from the same rows the
 * server path returns, so they cannot diverge.
 */
export function computePricesPayload({ rows, stores }) {
  return toCompactPayload({ rows, stores });
}

/** The brand summary payload (the matrix, not per-brand detail). */
export function computeBrandPayload({ rows, stores, priorityBrands = [], ownStoreId = null }) {
  return {
    rows,
    total: rows.length,
    priority_brands: priorityBrands,
    own_store_id: ownStoreId,
    filter_options: {
      stores: stores.map((store) => ({
        id: store.id,
        domain: store.domain,
        is_own: Boolean(store.is_own),
      })),
      states: [
        ...new Set(rows.flatMap((row) => Object.values(row.cells || {}).map((cell) => cell.state))),
      ].sort(),
    },
  };
}



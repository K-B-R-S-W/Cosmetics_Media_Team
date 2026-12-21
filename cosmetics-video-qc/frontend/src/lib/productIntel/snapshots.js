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
  // Statuses such as "not enough data" change with the calendar, not with a write,
  // so a payload is never reused on a later day (Sri Lanka time).
  parts.push(`day:${new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10)}`);
  return createHash("sha1").update(parts.join("|")).digest("hex").slice(0, 16);
}

// `prices_rows` lives in its own table (migration 043) so the 040 kind CHECK
// stays untouched.
const PRICE_SNAPSHOT_KIND = "prices_rows";
const PRICE_TABLE = "product_intel_price_snapshots";

/**
 * Where a kind's payload is stored.
 *
 * `product_intel_snapshots.kind` has a CHECK (migration 040) listing only
 * 'overview' and 'brand_presence'; widening it needs migration 049, which is
 * written but deliberately not applied. A new kind cannot be persisted there
 * today, and a write that fails would quietly turn every request back into a
 * full recompute — the behaviour this module exists to prevent.
 *
 * So the kinds added in this checkpoint are `"memory"`: they are cached in this
 * process, keyed by the same data_version, and never written to a table. That is
 * a real cache (an unchanged version costs zero database reads, not a small
 * one), needs no migration, and cannot fail a request. When 049 is applied the
 * kind can be promoted to `"table"` by adding one line here.
 */
const STORAGE = {
  overview: "table",
  brand_presence: "table",
  dashboard_section: "table",
  [PRICE_SNAPSHOT_KIND]: "price_table",
  changes_rows: "memory",
  review_pending: "memory",
  review_decided: "memory",
};

// Bounded so a long-lived process cannot grow without limit. Every entry is
// keyed by the data_version it was computed from, so eviction costs a recompute
// and never a stale answer.
const MEMO_MAX = 16;
const memo = new Map();

function memoGet(kind, trustMode, dataVersion) {
  const key = `${kind}|${trustMode}`;
  const entry = memo.get(key);
  if (!entry) return null;
  if (entry.dataVersion !== dataVersion) return null;
  if (!isCurrentSchema(entry.payload)) return null;
  return entry;
}

function memoSet(kind, trustMode, dataVersion, payload) {
  const key = `${kind}|${trustMode}`;
  memo.set(key, { dataVersion, payload, at: Date.now() });
  // Oldest first; the map is tiny, so a full sort is cheaper than bookkeeping.
  if (memo.size > MEMO_MAX) {
    const oldest = [...memo.entries()].sort((left, right) => left[1].at - right[1].at)[0];
    if (oldest) memo.delete(oldest[0]);
  }
}

/** Test seam: drop every in-process payload. */
export function resetSnapshotMemo() {
  memo.clear();
}

/**
 * Bumped whenever the SHAPE of a snapshot payload changes.
 *
 * A snapshot is only reused when its data_version matches; that catches data
 * changes but not code changes. Without this a payload written by older code
 * would be served to newer code, which is how the Overview banner once read
 * "Based on 0 of 0 stores" while the live data was fine. A stored payload whose
 * version is not exactly this number is recomputed, never shown.
 *
 * CHECKPOINT 15 A1: this was still 2 after the Brand Presence exclusion shipped,
 * because that change altered WHICH ROWS a payload contains, not its shape. The
 * data_version did not move either — the fix reads no table that VERSION_QUERIES
 * touches — so the route kept serving an 855-row snapshot that still held every
 * store-name brand, and the live 844-row build never reached the page. Bumping to 3
 * invalidates every stored payload once, so the corrected rows are computed.
 *
 * 4 (2026-11-29): Price Comparison rows now carry `image_url` and `image_source`.
 * A stored 3 payload has neither, so every row would keep showing initials.
 *
 * THE RULE THIS ENCODES: a change that alters the CONTENT a payload would contain
 * must bump this number. `BRAND_RULE_VERSION` below makes that explicit for the one
 * kind that has already been bitten by it.
 *
 * 5 (2026-12-11): Price Comparison rows carry `suspect_matches`, and a flagged
 * cheapest offer carries its flags.
 * 6 (2026-12-11): a g/ml label difference within 10% is no longer "Different size".
 * 7: Price Comparison rows carry `priority`.
 */
export const SNAPSHOT_SCHEMA_VERSION = 7;

/**
 * The Brand Presence row-selection rule, as a value rather than an assumption.
 *
 * A brand row is dropped when its key or its display label is a registered store.
 * That rule has changed twice (C.1 quantity keys, then D14.3 store names), and each
 * time the guard above had to be remembered by hand. Stamping the payload with this
 * version means the route can PROVE the stored rows were produced by the current
 * rule; a payload from an older rule is recomputed instead of served.
 *
 * Bump this whenever `buildBrandMatrix` would choose a different set of rows.
 */
export const BRAND_RULE_VERSION = 2;

export async function getSnapshot(supabase, kind, trustMode) {
  if (STORAGE[kind] === "memory") return null; // served by memoGet in readThroughSnapshot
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
  if (STORAGE[kind] === "memory") {
    memoSet(kind, trustMode, dataVersion, stamped);
    return;
  }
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
 *
 * A `"memory"` kind is answered from this process first, and an unchanged
 * data_version therefore costs ZERO database reads. That is the property the
 * request-count tests assert: a second call at the same version must not issue
 * a single query.
 */
export async function readThroughSnapshot(
  supabase,
  { kind, trustMode, dataVersion, compute },
) {
  if (STORAGE[kind] === "memory") {
    const cached = memoGet(kind, trustMode, dataVersion);
    if (cached) {
      return {
        payload: cached.payload,
        source: "snapshot",
        computed_at: new Date(cached.at).toISOString(),
      };
    }
    const payload = await compute();
    // writeSnapshot stamps and stores; the returned payload must carry the same
    // stamp so a first response and a cached one are byte-identical.
    const stamped = withSchemaVersion(payload);
    memoSet(kind, trustMode, dataVersion, stamped);
    return { payload: stamped, source: "live", computed_at: new Date().toISOString() };
  }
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
    // CHECKPOINT 15 A1: the row-selection rule is stamped into the payload, so the
    // route can refuse a cached table built by an older rule instead of trusting it.
    brand_rule_version: BRAND_RULE_VERSION,
    // The exclusions travel with the rows they describe; without them the page could
    // show the corrected table but a stale footnote count.
    store_brand_exclusions: rows.store_brand_exclusions || {
      keys: [],
      labels: [],
      products: 0,
      by_key: [],
    },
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

/**
 * Was this Brand Presence payload produced by the CURRENT row-selection rule?
 *
 * `schema_version` guards the payload's SHAPE; this guards its CONTENT. A payload
 * with no rule version predates the stamp, which means it was built by whatever the
 * rule was at the time, so it is not trusted.
 */
export function isCurrentBrandRule(payload) {
  return Boolean(payload) && payload.brand_rule_version === BRAND_RULE_VERSION;
}



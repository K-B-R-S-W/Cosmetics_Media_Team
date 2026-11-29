/**
 * CHECKPOINT 16 — measure the compact Price Comparison payload, before and after
 * adding `image_url`, using the REAL snapshot builder and REAL data.
 *
 *   node --env-file=.env.local scripts/pi16_payload_size.mjs
 *
 * READ-ONLY: it loads, builds and serialises; it never writes, scans or mutates.
 * Reports raw bytes and gzip bytes, which is the gate the owner set (stop if raw
 * growth is over 15%).
 */
import { createClient } from "@supabase/supabase-js";
import { gzipSync } from "node:zlib";

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } },
);

const server = await import("../src/lib/productIntel/server.js");
const data = await import("../src/lib/productIntel/data.js");
const priceRows = await import("../src/lib/productIntel/priceRows.js");

const priceData = await server.loadPriceData(supabase);
const rows = data.buildPriceRows({
  ownProducts: priceData.ownProducts,
  ownVariants: priceData.ownVariants,
  matches: priceData.matches,
  offers: priceData.offers,
  stores: priceData.stores,
  storeHealth: priceData.storeHealth,
  trustMode: "strict",
  exclusionReasons: priceData.exclusionReasons,
});

const compactStores = priceData.stores.filter((store) => !store.is_own);
const payload = priceRows.toCompactPayload({ rows, stores: compactStores });
const raw = JSON.stringify(payload);
const rawBytes = Buffer.byteLength(raw, "utf8");
const gzipBytes = gzipSync(Buffer.from(raw, "utf8")).length;

// How many rows would actually carry a non-null image, so the growth is explainable.
const withImage = rows.filter((row) => row.image_url).length;
const uniqueImageUrls = new Set(rows.map((row) => row.image_url).filter(Boolean)).size;

console.log(
  JSON.stringify(
    {
      rows: rows.length,
      columns: payload.columns.length,
      column_names: payload.columns,
      raw_bytes: rawBytes,
      raw_kb: Math.round(rawBytes / 102.4) / 10,
      gzip_bytes: gzipBytes,
      gzip_kb: Math.round(gzipBytes / 102.4) / 10,
      rows_with_image: withImage,
      unique_image_urls: uniqueImageUrls,
    },
    null,
    2,
  ),
);

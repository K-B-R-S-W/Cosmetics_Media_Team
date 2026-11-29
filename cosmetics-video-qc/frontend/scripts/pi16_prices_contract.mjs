/**
 * CHECKPOINT 16 — the REAL prices route, on REAL data, proving the image reaches the
 * browser. READ-ONLY.
 *
 *   node --env-file=.env.local scripts/pi16_prices_contract.mjs
 *
 * It calls the route module (no HTTP mock), then decodes the compact payload the way
 * the tab does, and reports coverage. This is the check that the patch actually
 * works: `image_url` must survive toCompactPayload -> fromCompactPayload, and the
 * expanded detail must still work.
 */
import { createClient } from "@supabase/supabase-js";
import { register } from "node:module";

register("../tests/support/jsxLoader.mjs", import.meta.url);
process.env.NEXT_PUBLIC_SUPABASE_URL =
  process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  { auth: { persistSession: false } },
);
const serverModule = await import("../src/lib/supabaseServer.js");
serverModule.setServerSupabase(supabase);

const route = await import("../src/app/api/product-intel/prices/route.js");
const priceRows = await import("../src/lib/productIntel/priceRows.js");

const started = process.hrtime.bigint();
const response = await route.GET(
  new Request("http://local/api/product-intel/prices?snapshot=1"),
);
const body = await response.json();
const ms = Math.round((Number(process.hrtime.bigint() - started) / 1e6) * 10) / 10;

const decoded = priceRows.fromCompactPayload(body);
const rows = decoded.rows;
const withImage = rows.filter((row) => row.image_url);
const unique = new Set(withImage.map((row) => row.image_url));

// The detail route, for a row that has an image, so expansion is proven unaffected.
const sample = withImage[0];
let detail = null;
if (sample) {
  const detailRoute = await import(
    "../src/app/api/product-intel/prices/[productId]/route.js"
  );
  const detailResponse = await detailRoute.GET(
    new Request(`http://local/api/product-intel/prices/${sample.id}`),
    { params: Promise.resolve({ productId: sample.id }) },
  );
  const payload = await detailResponse.json();
  detail = {
    status: detailResponse.status,
    product: payload.name || null,
    variants: (payload.variants || []).length,
    offers: (payload.variants || []).reduce((n, v) => n + (v.offers || []).length, 0),
    offer_images: (payload.variants || [])
      .flatMap((v) => v.offers || [])
      .filter((offer) => offer.image_url).length,
  };
}

serverModule.setServerSupabase(null);

console.log(
  JSON.stringify(
    {
      status: response.status,
      served_from: body.served_from,
      schema_sensitive: true,
      ms,
      rows: rows.length,
      columns: body.columns?.length,
      has_image_column: (body.columns || []).includes("image_url"),
      rows_with_image: withImage.length,
      image_coverage_pct: rows.length
        ? Math.round((withImage.length * 1000) / rows.length) / 10
        : 0,
      unique_image_urls: unique.size,
      sample: sample
        ? { id: sample.id, name: sample.name, image_url: sample.image_url }
        : null,
      detail,
      // The list contract: variants must stay empty so the payload stays small.
      all_variants_empty: rows.every((row) => (row.variants || []).length === 0),
    },
    null,
    2,
  ),
);

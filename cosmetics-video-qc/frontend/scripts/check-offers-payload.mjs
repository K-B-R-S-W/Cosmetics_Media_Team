// 1.5 reproduction: does the REAL offers payload carry variants for the product
// the owner reported? Runs the same server functions the route uses, against the
// real database, so the answer is not a fixture.
import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("missing supabase env");
  process.exit(2);
}

const { loadProductOfferData } = await import("../src/lib/productIntel/server.js");
const { buildProductOffers } = await import("../src/lib/productIntel/data.js");

const supabase = createClient(url, key, { auth: { persistSession: false } });
const productId = process.argv[2];
const data = await loadProductOfferData(supabase, productId);
if (!data.product) {
  console.log(JSON.stringify({ productId, product: null }, null, 2));
  process.exit(0);
}
const payload = buildProductOffers({
  product: data.product,
  variants: data.variants,
  matches: data.matches,
  offers: data.offers,
  stores: data.stores,
  storeHealth: data.storeHealth,
  trustMode: "strict",
  exclusionReasons: data.exclusionReasons,
});
console.log(
  JSON.stringify(
    {
      productId,
      name: payload.name,
      variants: payload.variants.length,
      offersPerVariant: payload.variants.map((v) => ({
        title: v.title,
        offers: (v.offers || []).length,
        inStock: (v.offers || []).filter((o) => o.available).length,
      })),
    },
    null,
    2,
  ),
);

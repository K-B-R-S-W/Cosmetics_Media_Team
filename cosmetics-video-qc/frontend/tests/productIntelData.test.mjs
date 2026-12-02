import test from "node:test";
import assert from "node:assert/strict";

import {
  buildBrandMatrix,
  buildChanges,
  buildOverview,
  buildPriceRows,
  buildReviewQueue,
  buildStoreHealth,
  buildStoresView,
  latestFeedCheckpointsByStore,
  pickRowImage,
} from "../src/lib/productIntel/data.js";

const stores = [
  { id: "s0", domain: "cosmetics.lk", display_name: "Cosmetics.lk", is_own: true, is_enabled: true, platform: "shopify", extraction_route: "shopify_feed_country_lk", brand_source: "vendor", barcode_source: "js", stock_source: "country_lk_feed" },
  { id: "s1", domain: "kikibeauty.lk", display_name: "Kiki", is_own: false, is_enabled: true, platform: "woocommerce", extraction_route: "woo_store_api", brand_source: "brand_taxonomy", barcode_source: "none", stock_source: "feed" },
];
const storeScans = [
  { id: "ss0", scan_id: "scan-1", store_id: "s0", status: "complete", scope: "full_catalogue", finished_at: "2026-11-25T08:00:00Z", records_read: 1, expected_records: 1 },
  { id: "ss1", scan_id: "scan-1", store_id: "s1", status: "complete", scope: "full_catalogue", finished_at: "2026-11-25T08:10:00Z", records_read: 1, expected_records: 1 },
];
const ownProducts = [{ id: "p1", title: "CeraVe SA Smoothing Cleanser 473ml", brand_key: "cerave", vendor: "CeraVe" }];
const ownVariants = [{ id: "v1", own_product_id: "p1", sku: "CER01", title: "CeraVe SA Smoothing Cleanser 473ml", brand_key: "cerave", size_value: 473, size_unit: "ml", size_text: "473ml", effective_price_lkr: 15950, stock_state: "in_stock", currency: "LKR" }];
const offers = [{ id: "o1", store_id: "s1", external_product_id: "k1", variant_key: "", title: "CeraVe SA Smoothing Cleanser 473ml", brand_key: "cerave", brand_raw: "CeraVe", size_value: 473, size_unit: "ml", size_text: "473ml", effective_price_lkr: 14000, price_lkr: 14000, stock_state: "in_stock", currency: "LKR", source_url: "https://kikibeauty.lk/p/1", observed_at: "2026-11-25T08:10:00Z" }];
const matches = [{ id: "m1", own_variant_id: "v1", store_id: "s1", offer_id: "o1", state: "accepted", confidence: "barcode_verified", reason: "barcode", evidence: { edition: { relation: "same" } }, created_at: "2026-11-25T08:10:00Z" }];
const health = buildStoreHealth(stores, storeScans);

test("price rows build a matched parent with a cheaper competitor", () => {
  const rows = buildPriceRows({
    ownProducts,
    ownVariants,
    matches,
    offers,
    stores,
    storeHealth: health,
    trustMode: "strict",
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "matched");
  assert.equal(rows[0].brand_key, "cerave");
  assert.equal(rows[0].offers_available, 1);
  assert.equal(rows[0].cheapest.store_domain, "kikibeauty.lk");
  assert.equal(rows[0].gap_pct, -12.225705329153605);
  assert.equal(rows[0].variants[0].offers[0].available, true);
});

test("overview exposes KPI identities and gaps", () => {
  const overview = buildOverview({
    ownProducts,
    ownVariants,
    matches,
    offers,
    stores,
    storeHealth: health,
    events: [],
    exclusionReasons: {},
    trustMode: "strict",
  });
  assert.equal(overview.kpis.totals.all_records, 1);
  assert.equal(overview.kpis.totals.matched, 1);
  assert.equal(overview.kpis.totals.matched_with_available_offer, 1);
  assert.equal(overview.biggest_gaps.length, 1);
  assert.equal(overview.scan_health.length, 2);
});

test("brand matrix marks a competitor cell Products Found", () => {
  const rows = buildBrandMatrix({
    ownProducts,
    ownVariants,
    offers,
    stores: stores.filter((store) => !store.is_own),
    storeHealth: health,
    listings: [],
  });
  const cerave = rows.find((row) => row.brand_key === "cerave");
  assert.equal(cerave.carried, true);
  assert.equal(cerave.cells.s1.state, "products_found");
  assert.equal(cerave.cells.s1.count, 1);
});

test("review queue only includes pending matches", () => {
  const pending = [{ ...matches[0], state: "pending", confidence: "name_strong", reason: "strong_name" }];
  const rows = buildReviewQueue({ matches: pending, ownVariants, ownProducts, offers, stores });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].reason, "strong_name");
  assert.equal(rows[0].store_domain, "kikibeauty.lk");
  assert.equal(buildReviewQueue({ matches, ownVariants, ownProducts, offers, stores }).length, 0);
});

test("changes mark events from matched offers", () => {
  const events = [{ id: "e1", store_id: "s1", offer_id: "o1", event_type: "price_decrease", observed_at: "2026-11-25T08:10:00Z", current_value: { price: 14000 } }];
  const rows = buildChanges({ events, offers, matches, stores, storeScans });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].matched, true);
  assert.equal(rows[0].snapshot_count, 1);
});

/*
 * CHECKPOINT 16 (follow-up) — the Price Changes thumbnail.
 *
 * PriceChangesTab renders <ProductThumb url={row.image_url}>, but buildChanges never
 * copied the field, so every row showed initials even though the offer had a picture.
 * The route returns rows directly (no compact payload, no snapshot), so this pins the
 * plain copy and the null case.
 */
test("a change row carries its offer's image, and null when there is none", () => {
  const base = {
    id: "e1",
    store_id: "s1",
    offer_id: "o1",
    event_type: "price_decrease",
    observed_at: "2026-11-25T08:10:00Z",
    current_value: { price: 14000 },
  };

  const withImage = buildChanges({
    events: [base],
    // The offer is joined by id, so a copy on the OFFER is what the row must pick up.
    offers: [{ ...offers[0], image_url: "https://cdn.example/kiki-cerave.jpg" }],
    matches,
    stores,
    storeScans,
  });
  assert.equal(withImage.length, 1);
  assert.equal(withImage[0].image_url, "https://cdn.example/kiki-cerave.jpg");

  const withoutImage = buildChanges({
    events: [base],
    offers: [{ ...offers[0], image_url: null }],
    matches,
    stores,
    storeScans,
  });
  assert.equal(withoutImage[0].image_url, null);

  // An absent field is null too, never undefined: a stored offer written before the
  // column existed must not render the string "undefined".
  const absent = buildChanges({
    events: [base],
    offers: [{ ...offers[0], image_url: undefined }],
    matches,
    stores,
    storeScans,
  });
  assert.equal(absent[0].image_url, null);

  // An event whose offer row is gone entirely must still produce a row, with no image.
  const orphan = buildChanges({
    events: [{ ...base, offer_id: "missing" }],
    offers,
    matches,
    stores,
    storeScans,
  });
  assert.equal(orphan.length, 1);
  assert.equal(orphan[0].image_url, null);
  assert.equal(orphan[0].title, "Unknown product");
});

test("stores view groups latest health and scan history", () => {
  const scans = [{ id: "scan-1", mode: "full_catalogue", scope: "full_catalogue", status: "complete", created_at: "2026-11-25T08:00:00Z", triggered_by: "u1" }];
  const view = buildStoresView({ stores, storeHealth: health, scans, storeScans });
  assert.equal(view.stores.length, 2);
  assert.equal(view.stores[1].latest.status, "complete");
  assert.equal(view.scans.length, 1);
  assert.equal(view.scans[0].stores.length, 2);
});

test("the stores view carries the newest resume cursor, and only for the store that has one", () => {
  const checkpoints = [
    { store_id: "s1", feed_pass: "plain", next_page: 4, pages_read_total: 3, page_size: 250, updated_at: "2026-11-30T09:00:00Z" },
    // A later attempt on the same pass: this is the one a resume would use.
    { store_id: "s1", feed_pass: "plain", next_page: 6, pages_read_total: 5, page_size: 250, updated_at: "2026-12-01T09:00:00Z" },
  ];
  const view = buildStoresView({ stores, storeHealth: health, scans: [], storeScans, checkpoints });
  const kiki = view.stores.find((store) => store.id === "s1");
  assert.equal(kiki.feed_checkpoint.next_page, 6);
  assert.equal(kiki.feed_checkpoint.pages_read_total, 5);
  // The freshness window is attached server-side because the browser cannot read
  // PRODUCT_INTEL_FEED_CHECKPOINT_MAX_AGE_HOURS.
  assert.equal(kiki.feed_checkpoint.max_age_hours, 24);
  assert.equal(view.stores.find((store) => store.id === "s0").feed_checkpoint, null);
});

test("latestFeedCheckpointsByStore keeps one row per store and never a stale pass", () => {
  const byStore = latestFeedCheckpointsByStore(
    [
      { store_id: "s1", feed_pass: "plain", next_page: 2, updated_at: "2026-11-30T09:00:00Z" },
      { store_id: "s1", feed_pass: "plain", next_page: 7, updated_at: "2026-12-01T09:00:00Z" },
      { store_id: "s2", feed_pass: "country_lk", next_page: 3, updated_at: "2026-12-01T08:00:00Z" },
    ],
    {},
  );
  assert.equal(Object.keys(byStore).length, 2);
  assert.equal(byStore.s1.next_page, 7);
  assert.equal(byStore.s2.feed_pass, "country_lk");
  assert.equal(byStore.s2.max_age_hours, 24);
});

/*
 * CHECKPOINT 16 — the Price Comparison row image.
 *
 * The row used to pass `primary.image_url` to ProductThumb, but `variantView()` never
 * copies `image_url`, so every row showed initials while the expanded offers showed
 * pictures. `pickRowImage` decides the URL once, on the server-side row.
 */
test("price row picks our own image, then a verified competitor image, then none", () => {
  const build = (own, offerImage) =>
    buildPriceRows({
      ownProducts: [{ ...ownProducts[0], image_source_url: own.product }],
      ownVariants: [{ ...ownVariants[0], image_url: own.variant }],
      matches,
      offers: [{ ...offers[0], image_url: offerImage }],
      stores,
      storeHealth: health,
      trustMode: "strict",
    })[0];

  // Our variant image wins over everything.
  const ours = build(
    { variant: "https://cdn.example/own-variant.jpg", product: "https://cdn.example/own-product.jpg" },
    "https://cdn.example/theirs.jpg",
  );
  assert.equal(ours.image_url, "https://cdn.example/own-variant.jpg");
  assert.equal(ours.image_source, "own");

  // With no variant image, our PRODUCT image is next.
  const productOnly = build(
    { variant: null, product: "https://cdn.example/own-product.jpg" },
    "https://cdn.example/theirs.jpg",
  );
  assert.equal(productOnly.image_url, "https://cdn.example/own-product.jpg");
  assert.equal(productOnly.image_source, "own");

  // With neither, fall back to the VERIFIED competitor offer: same product by rule.
  const fallback = build({ variant: null, product: null }, "https://cdn.example/theirs.jpg");
  assert.equal(fallback.image_url, "https://cdn.example/theirs.jpg");
  assert.equal(fallback.image_source, "competitor");

  // Nothing anywhere: null, never a placeholder URL.
  const none = build({ variant: null, product: null }, null);
  assert.equal(none.image_url, null);
  assert.equal(none.image_source, null);

  // The list payload must NOT grow by one URL per variant: variantView does not carry it.
  assert.equal("image_url" in none.variants[0], false);
});

test("pickRowImage prefers an AVAILABLE competitor offer when several carry an image", () => {
  const offers = [
    { id: "o-out", image_url: "https://cdn.example/out.jpg", available: false },
    { id: "o-in", image_url: "https://cdn.example/in.jpg", available: true },
  ];
  assert.equal(pickRowImage(null, null, offers).url, "https://cdn.example/in.jpg");
  // With none available, the first with an image is better than nothing.
  assert.equal(
    pickRowImage(null, null, offers.map((offer) => ({ ...offer, available: false }))).url,
    "https://cdn.example/out.jpg",
  );
  // An offer with no image is never picked over one with an image.
  assert.equal(
    pickRowImage(null, null, [{ id: "a", image_url: null }, ...offers]).url,
    "https://cdn.example/in.jpg",
  );
});

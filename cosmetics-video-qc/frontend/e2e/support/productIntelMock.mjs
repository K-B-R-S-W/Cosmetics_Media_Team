const STORE_OWN = {
  id: "s-own",
  domain: "cosmetics.lk",
  display_name: "Cosmetics.lk",
  is_own: true,
  is_enabled: true,
  platform: "shopify",
  extraction_route: "shopify_feed_country_lk",
  brand_source: "vendor",
  barcode_source: "js",
  stock_source: "country_lk_feed",
  brand_scope_available: false,
  background_job: false,
  apify_fallback_enabled: false,
  estimate: { duration_sec: 120, duration_source: "test", max_records: 1239, cost_usd: 0 },
  latest: {
    id: "ss-own",
    store_id: "s-own",
    status: "complete",
    scope: "full_catalogue",
    finished_at: "2026-11-25T08:00:00Z",
    records_read: 1239,
    expected_records: 1239,
    price_parse_rate: 100,
    duration_sec: 120,
    cost_usd: 0,
    request_count: 5,
    errors: [],
  },
  health: { has_complete_full_scan: true, last_successful_full_at: "2026-11-25T08:00:00Z", last_scan: null },
  last_successful_full_at: "2026-11-25T08:00:00Z",
  last_tracked_at: null,
  products: 1239,
  coverage: { read: 1239, expected: 1239, pct: 100 },
  price_parse_rate: 100,
  duration_sec: 120,
  cost_usd: 0,
  request_count: 5,
  errors: [],
  error_class: null,
  note: null,
};

const STORE_KIKI = {
  id: "s-kiki",
  domain: "kikibeauty.lk",
  display_name: "Kiki Beauty",
  is_own: false,
  is_enabled: true,
  platform: "woocommerce",
  extraction_route: "woo_store_api",
  brand_source: "brand_taxonomy",
  barcode_source: "none",
  stock_source: "feed",
  brand_scope_available: false,
  background_job: false,
  apify_fallback_enabled: false,
  estimate: { duration_sec: 120, duration_source: "test", max_records: 365, cost_usd: 0 },
  latest: {
    id: "ss-kiki",
    store_id: "s-kiki",
    status: "complete",
    scope: "full_catalogue",
    finished_at: "2026-11-25T08:10:00Z",
    records_read: 365,
    expected_records: 365,
    price_parse_rate: 100,
    duration_sec: 120,
    cost_usd: 0,
    request_count: 4,
    errors: [],
  },
  health: { has_complete_full_scan: true, last_successful_full_at: "2026-11-25T08:10:00Z", last_scan: null },
  last_successful_full_at: "2026-11-25T08:10:00Z",
  last_tracked_at: null,
  products: 365,
  coverage: { read: 365, expected: 365, pct: 100 },
  price_parse_rate: 100,
  duration_sec: 120,
  cost_usd: 0,
  request_count: 4,
  errors: [],
  error_class: null,
  note: null,
};

const STORE_BH = {
  id: "s-bh",
  domain: "beautyharbour.lk",
  display_name: "Beauty Harbour",
  is_own: false,
  is_enabled: true,
  platform: "custom",
  extraction_route: "custom_jsonld",
  brand_source: "jsonld_brand",
  barcode_source: "none",
  stock_source: "jsonld",
  brand_scope_available: false,
  background_job: true,
  apify_fallback_enabled: false,
  estimate: { duration_sec: 810, duration_source: "test", max_records: 771, cost_usd: 0 },
  latest: {
    id: "ss-bh",
    store_id: "s-bh",
    status: "blocked",
    scope: "full_catalogue",
    finished_at: "2026-11-25T08:20:00Z",
    records_read: 0,
    expected_records: 771,
    price_parse_rate: 0,
    duration_sec: 12,
    cost_usd: 0,
    request_count: 2,
    http_status: 403,
    error_class: "http_403",
    errors: [{ class: "http_403", message: "blocked with HTTP 403", url: "https://beautyharbour.lk/sitemap.xml" }],
  },
  health: { has_complete_full_scan: false, last_successful_full_at: null, last_scan: null },
  last_successful_full_at: null,
  last_tracked_at: null,
  products: 0,
  coverage: { read: 0, expected: 771, pct: 0 },
  price_parse_rate: 0,
  duration_sec: 12,
  cost_usd: 0,
  request_count: 2,
  errors: [{ class: "http_403", message: "blocked with HTTP 403" }],
  error_class: "http_403",
  note: "Robots/403; not retried.",
};

const PRICE_ROWS = [
  {
    id: "p1",
    product_id: "p1",
    name: "CeraVe SA Smoothing Cleanser 473ml",
    brand_key: "cerave",
    brand: "CeraVe",
    sku: "CER01",
    family_key: "cerave|sa smoothing cleanser",
    our_price: 15950,
    our_regular: 15950,
    our_sale: null,
    our_stock: "in_stock",
    status: "matched",
    offers_available: 1,
    offers_total: 1,
    cheapest: { store_id: "s-kiki", store_domain: "kikibeauty.lk", price_lkr: 14000, offer_id: "o1" },
    difference_lkr: -1950,
    gap_pct: -12.2,
    gap_lkr: -1950,
    unit_price: { ours: 3372.09, competitor: 2960 },
    confidence: "barcode_verified",
    positions: ["competitor_cheaper"],
    store_ids: ["s-kiki"],
    // The real payload carries these; without them the "in stock at" cell has
    // nothing to render and the count/offers agreement cannot be tested.
    store_count: 1,
    in_stock_count: 1,
    stores_in_stock: ["s-kiki"],
    stock_states: ["in_stock"],
    editions: ["same"],
    max_cheaper_gap_pct: 12.2,
    search: "cerave sa smoothing cleanser 473ml cer01",
    // CHECKPOINT 16: the row thumbnail. p1 has one; p2 deliberately has none, so the
    // spec can prove BOTH the image path and the initials fallback on the same page.
    // A local data URL keeps the test hermetic: no network, and it cannot 404. The
    // image is deliberately a bright blue tile so a screenshot shows that it rendered,
    // rather than a dark square that reads as an empty placeholder.
    image_url:
      "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI0MCIgaGVpZ2h0PSI0MCI+PHJlY3Qgd2lkdGg9IjQwIiBoZWlnaHQ9IjQwIiBmaWxsPSIjMGVhNWU5Ii8+PGNpcmNsZSBjeD0iMjAiIGN5PSIxNSIgcj0iNyIgZmlsbD0iI2YwZjlmZiIvPjxyZWN0IHg9IjgiIHk9IjI2IiB3aWR0aD0iMjQiIGhlaWdodD0iOCIgcng9IjIiIGZpbGw9IiNmMGY5ZmYiLz48L3N2Zz4=",
    image_source: "competitor",
    variants: [
      {
        id: "v1",
        sku: "CER01",
        title: "CeraVe SA Smoothing Cleanser 473ml",
        size: { unit: "ml", value: 473, text: "473ml" },
        status: "matched",
        effective_price_lkr: 15950,
        unit_price_lkr: 3372.09,
        stock_state: "in_stock",
        offers_available: 1,
        offers_total: 1,
        offers: [
          {
            id: "o1",
            store_id: "s-kiki",
            store_domain: "kikibeauty.lk",
            title: "CeraVe SA Smoothing Cleanser 473ml",
            variant_text: null,
            source_url: "https://kikibeauty.lk/product/cerave",
            // A deliberately unresolvable URL so the fallback test has something
            // to prove: the thumbnail must fall back to initials, not show a
            // broken-image icon.
            image_url: "https://127.0.0.1:1/missing.jpg",
            regular_price_text: "14000",
            sale_price_text: null,
            original_price_text: "14000",
            currency: "LKR",
            effective_price_lkr: 14000,
            stock_state: "in_stock",
            country_edition: null,
            edition_relation: "same",
            unit_price_lkr: 2960,
            difference_lkr: -1950,
            difference_pct: -12.2,
            confidence: "barcode_verified",
            available: true,
            stale: false,
            observed_at: "2026-11-25T08:10:00Z",
            evidence: { edition: { relation: "same" } },
          },
        ],
      },
    ],
  },
  {
    // 1.5 fixture: a row with NO offers at all. Expanding it used to render a
    // blank area after "Loading offers…"; it must render the explicit empty
    // message instead.
    id: "p3",
    product_id: "p3",
    name: "CeraVe Hydrating Cleanser 236ml",
    brand_key: "cerave",
    brand: "CeraVe",
    sku: "CER02",
    family_key: "cerave|hydrating cleanser",
    our_price: 4200,
    our_regular: 4200,
    our_sale: null,
    our_stock: "out_of_stock",
    status: "no_comparable_offer",
    offers_available: 0,
    offers_total: 0,
    cheapest: null,
    difference_lkr: null,
    gap_pct: null,
    gap_lkr: null,
    unit_price: { ours: null, competitor: null },
    confidence: "none",
    positions: ["no_offer"],
    store_ids: [],
    store_count: 0,
    in_stock_count: 0,
    stores_in_stock: [],
    stock_states: ["out_of_stock"],
    editions: [],
    max_cheaper_gap_pct: null,
    search: "cerave hydrating cleanser 236ml cer02",
    variants: [
      {
        id: "v3",
        sku: "CER02",
        title: "CeraVe Hydrating Cleanser 236ml",
        size: { unit: "ml", value: 236, text: "236ml" },
        status: "no_comparable_offer",
        effective_price_lkr: 4200,
        unit_price_lkr: null,
        stock_state: "out_of_stock",
        offers_available: 0,
        offers_total: 0,
        offers: [],
      },
    ],
  },
  {
    id: "p2",
    product_id: "p2",
    name: "Keune Tinta Color 60ml",
    brand_key: "keune",
    brand: "Keune",
    sku: "CE18_1",
    family_key: "keune|tinta color",
    our_price: 3500,
    our_regular: 3500,
    our_sale: null,
    our_stock: "in_stock",
    status: "could_not_verify",
    offers_available: 0,
    offers_total: 1,
    cheapest: null,
    difference_lkr: null,
    gap_pct: null,
    gap_lkr: null,
    unit_price: { ours: 5833.33, competitor: null },
    confidence: "name_strong",
    positions: [],
    store_ids: ["s-kiki"],
    store_count: 1,
    in_stock_count: 0,
    stores_in_stock: [],
    stock_states: ["in_stock"],
    editions: ["not_stated"],
    max_cheaper_gap_pct: null,
    search: "keune tinta color 60ml ce18_1",
    variants: [
      {
        id: "v2",
        sku: "CE18_1",
        title: "Keune Tinta Color 60ml",
        size: { unit: "ml", value: 60, text: "60ml" },
        status: "could_not_verify",
        effective_price_lkr: 3500,
        unit_price_lkr: 5833.33,
        stock_state: "in_stock",
        offers_available: 0,
        offers_total: 1,
        offers: [
          {
            id: "o2",
            store_id: "s-kiki",
            store_domain: "kikibeauty.lk",
            title: "Keune Tinta Color 60ml 6.0 Dark Blonde",
            variant_text: "6.0 Dark Blonde",
            source_url: "https://kikibeauty.lk/product/keune",
            regular_price_text: "3500",
            sale_price_text: null,
            original_price_text: "3500",
            currency: "LKR",
            effective_price_lkr: 3500,
            stock_state: "in_stock",
            country_edition: null,
            edition_relation: "not_stated",
            unit_price_lkr: 5833.33,
            difference_lkr: 0,
            difference_pct: 0,
            confidence: "name_strong",
            available: false,
            stale: false,
            observed_at: "2026-11-25T08:10:00Z",
            evidence: { edition: { relation: "not_stated" } },
          },
        ],
      },
    ],
  },
];

const BRAND_ROWS = [
  // A brand we do not sell: the route never lists it.
  { brand_key: "notours", label: "Not Ours", carried: false, total_products: 1, total_available: 1, stores_carrying: 1, competitor_stores_carrying: 1, cells: { "s-kiki": { state: "products_found", count: 1, available_count: 1 } } },
  {
    brand_key: "cerave",
    label: "CeraVe",
    carried: true,
    total_products: 1,
    total_available: 1,
    stores_carrying: 2,
    // CHECKPOINT 15 A2: the field the default view groups by. It counts competitors
    // only, so our own store is deliberately excluded from this number.
    competitor_stores_carrying: 1,
    cells: {
      "s-own": { state: "products_found", count: 1, available_count: 1 },
      "s-kiki": { state: "products_found", count: 1, available_count: 1 },
      "s-bh": { state: "could_not_verify", count: 0, available_count: 0 },
    },
  },
  {
    brand_key: "lagirl",
    label: "LA Girl",
    carried: true,
    total_products: 1,
    total_available: 1,
    stores_carrying: 1,
    competitor_stores_carrying: 1,
    cells: {
      "s-own": { state: "not_detected", count: 0, available_count: 0 },
      "s-kiki": { state: "products_found", count: 1, available_count: 1 },
      "s-bh": { state: "not_detected", count: 0, available_count: 0 },
    },
  },
  {
    // CHECKPOINT 15 A2: a brand WE carry that no competitor lists. This is the
    // shape that used to fill the table with all-dash rows, so it belongs in the
    // collapsed group and must be the fixture's proof of it.
    brand_key: "ourown",
    label: "Our Own Brand",
    carried: true,
    total_products: 2,
    total_available: 2,
    stores_carrying: 1,
    competitor_stores_carrying: 0,
    cells: {
      "s-own": { state: "products_found", count: 2, available_count: 2 },
      "s-kiki": { state: "not_detected", count: 0, available_count: 0 },
      "s-bh": { state: "not_detected", count: 0, available_count: 0 },
    },
  },
];

const PRIORITY_BRANDS = ["cerave", "keune", "anua", "cosrx", "theordinary"];

const CHANGE_ROWS = [
  {
    id: "e1",
    event_type: "price_decrease",
    store_id: "s-kiki",
    store_domain: "kikibeauty.lk",
    brand_key: "cerave",
    title: "CeraVe SA Smoothing Cleanser 473ml",
    offer_id: "o1",
    source_url: "https://kikibeauty.lk/product/cerave",
    previous_value: { price: 16000, stock: "in_stock", sale: false },
    current_value: { price: 14000, stock: "in_stock", sale: false },
    change_pct: -12.5,
    change_lkr: -2000,
    stock_state: "in_stock",
    scan_id: "scan-1",
    observed_at: "2026-11-25T08:10:00Z",
    matched: true,
    snapshot_count: 4,
    search: "cerave sa smoothing cleanser kikibeauty.lk",
    // CHECKPOINT 16 (follow-up): e1 HAS an image, e2 deliberately does NOT, so a single
    // page proves both the thumbnail and the initials fallback. A data URL keeps the
    // test hermetic and it cannot 404.
    image_url:
      "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI0MCIgaGVpZ2h0PSI0MCI+PHJlY3Qgd2lkdGg9IjQwIiBoZWlnaHQ9IjQwIiBmaWxsPSIjMGVhNWU5Ii8+PGNpcmNsZSBjeD0iMjAiIGN5PSIxNSIgcj0iNyIgZmlsbD0iI2YwZjlmZiIvPjxyZWN0IHg9IjgiIHk9IjI2IiB3aWR0aD0iMjQiIGhlaWdodD0iOCIgcng9IjIiIGZpbGw9IiNmMGY5ZmYiLz48L3N2Zz4=",
  },
  {
    id: "e2",
    event_type: "sold_out",
    store_id: "s-kiki",
    store_domain: "kikibeauty.lk",
    brand_key: "keune",
    title: "Keune Tinta Color 60ml",
    offer_id: "o2",
    source_url: "https://kikibeauty.lk/product/keune",
    previous_value: { price: 3500, stock: "in_stock", sale: false },
    current_value: { price: 3500, stock: "out_of_stock", sale: false },
    change_pct: 0,
    change_lkr: 0,
    stock_state: "out_of_stock",
    scan_id: "scan-1",
    observed_at: "2026-11-25T08:10:00Z",
    matched: true,
    snapshot_count: 4,
    search: "keune tinta color kikibeauty.lk",
  },
];

/** The pending queue after the final rules: only real questions remain. */
function reviewRows() {
  return [
    {
      id: "m-conflict",
      reason: "barcode_conflict",
      confidence: "barcode_conflict",
      state: "pending",
      created_at: "2026-11-25T08:00:00Z",
      barcode_conflict: true,
      own_variant_id: "v1",
      our_title: "CeraVe SA Smoothing Cleanser 473ml",
      our_sku: "CER01",
      our_price: 15950,
      offer_id: "o1",
      offer_title: "CeraVe SA Smoothing Cleanser 473ml",
      offer_url: "https://kikibeauty.lk/product/cerave",
      store_id: "s-kiki",
      store_domain: "kikibeauty.lk",
      offer_price: 14000,
      offer_stock: "in_stock",
      observed_at: "2026-11-25T08:10:00Z",
      evidence: {
        barcode: { ours: "8901234567890", theirs: "4006381333931", ours_valid: true, theirs_valid: true },
        manufacturer_code: { ours: null, theirs: null },
        brand: { ours: "cerave", theirs: "cerave" },
        name: { tokens_ours: ["sa", "smoothing", "cleanser"], tokens_theirs: ["sa", "smoothing", "cleanser"], score: 1 },
        size: { ours: [{ value: 473, unit: "ml", text: "473ml" }], theirs: [{ value: 473, unit: "ml", text: "473ml" }], match: true },
        variant: { ours: null, theirs: null },
        edition: { ours: null, theirs: null, relation: "not_stated" },
      },
    },
    {
      id: "m-size",
      reason: "size_unknown",
      confidence: "name_strong",
      state: "pending",
      created_at: "2026-11-25T08:05:00Z",
      barcode_conflict: false,
      own_variant_id: "v1",
      our_title: "CeraVe SA Smoothing Cleanser 473ml",
      our_sku: "CER01",
      our_price: 15950,
      offer_id: "o3",
      offer_title: "CeraVe SA Smoothing Cleanser",
      offer_url: "https://kikibeauty.lk/product/cerave-2",
      store_id: "s-kiki",
      store_domain: "kikibeauty.lk",
      offer_price: 15000,
      offer_stock: "in_stock",
      observed_at: "2026-11-25T08:10:00Z",
      evidence: {
        barcode: { ours: null, theirs: null, ours_valid: false, theirs_valid: false },
        manufacturer_code: { ours: null, theirs: null },
        brand: { ours: "cerave", theirs: "cerave" },
        name: { tokens_ours: ["sa", "smoothing", "cleanser"], tokens_theirs: ["sa", "smoothing", "cleanser"], score: 0.94 },
        size: { ours: [{ value: 473, unit: "ml", text: "473ml" }], theirs: [], match: null },
        variant: { ours: null, theirs: null },
        edition: { ours: null, theirs: null, relation: "not_stated" },
      },
    },
  ];
}

export function createProductIntelFixture() {
  return {
    stores: [STORE_OWN, STORE_KIKI, STORE_BH],
    priceRows: PRICE_ROWS,
    brandRows: BRAND_ROWS,
    changeRows: CHANGE_ROWS,
    reviewRows: reviewRows(),
    scanStatus: "complete",
  };
}

function json(route, payload, status = 200) {
  return route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(payload),
  });
}

export async function installProductIntelMocks(page, options = {}) {
  const fixture = options.fixture || createProductIntelFixture();
  const user = { id: "e2e-user", email: "e2e@example.test" };
  let review = fixture.reviewRows;
  let decided = [
    {
      id: "m-rule-1",
      reason: "strong_name",
      confidence: "confirmed",
      state: "accepted",
      system_rule: "name_confirmed",
      review_note: "system:rule:name_confirmed: score 0.9600, unique candidate, no conflict",
      created_at: "2026-11-25T08:02:00Z",
      barcode_conflict: false,
      our_title: "CeraVe Moisturising Cream 454g",
      our_sku: "CER02",
      our_price: 12500,
      offer_title: "CeraVe Moisturising Cream 454g",
      offer_url: "https://kikibeauty.lk/product/cerave-cream",
      store_id: "s-kiki",
      store_domain: "kikibeauty.lk",
      offer_price: 11900,
      offer_stock: "in_stock",
      observed_at: "2026-11-25T08:10:00Z",
      evidence: {
        barcode: { ours: "3606000570795", theirs: null, ours_valid: true, theirs_valid: false },
        brand: { ours: "cerave", theirs: "cerave" },
        name: { score: 0.96 },
        size: { match: true },
        edition: { relation: "not_stated" },
      },
    },
  ];
  let scan = null;

  await page.route("**/api/product-intel/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();

    if (path.endsWith("/api/product-intel/overview")) {
      return json(route, {
        trust_mode: url.searchParams.get("trust") || "strict",
        kpis: {
          totals: { all_records: 6, eligible: 5, matched: 2, matched_with_available_offer: 2, matched_none_available: 0, no_comparable_offer: 1, could_not_verify: 2, excluded: 1 },
          matching_coverage: { count: 2, denominator: 5, pct: 40 },
          price_position: { competitor_cheaper: 1, tie: 1, we_cheapest: 0, denominator: 2, competitor_cheaper_pct: 50, tie_pct: 50, we_cheapest_pct: 0 },
          competitor_price_index: 101,
          causes: { candidate: 1, edition_unverified: 1 },
          store_bars: [
            { store_id: "s-kiki", available: 2, competitor_cheaper: 1, tie: 1, we_cheapest: 0, low_sample: true, no_offers: false, domain: "kikibeauty.lk" },
            { store_id: "s-own", available: 0, competitor_cheaper: 0, tie: 0, we_cheapest: 0, low_sample: false, no_offers: true, domain: "cosmetics.lk" },
          ],
          stale_offers: 1,
          oldest_data_age_days: 8,
          statuses: {},
        },
        scan_health: fixture.stores.map((store) => ({
          store_id: store.id,
          domain: store.domain,
          display_name: store.display_name,
          latest: store.latest,
          has_complete_full_scan: Boolean(store.health?.has_complete_full_scan),
          last_successful_full_at: store.last_successful_full_at,
        })),
        store_bars: [
          { store_id: "s-kiki", available: 2, competitor_cheaper: 1, tie: 1, we_cheapest: 0, low_sample: true, no_offers: false, domain: "kikibeauty.lk" },
          { store_id: "s-own", available: 0, competitor_cheaper: 0, tie: 0, we_cheapest: 0, low_sample: false, no_offers: true, domain: "cosmetics.lk" },
        ],
        biggest_gaps: [fixture.priceRows[0]],
        latest_changes: fixture.changeRows,
        verification: {
          barcode: 620,
          rule: 48,
          reviewer: 0,
          total: 668,
          stores_with_verified: 2,
          stores_total: 2,
          stores: [
            { store_id: "s-kiki", domain: "kikibeauty.lk", verified: 660 },
            { store_id: "s-own", domain: "cosmetics.lk", verified: 8 },
          ],
        },
        data_quality: {
          excluded_by_reason: [{ reason: "Bundle SKU", count: 1 }],
          could_not_verify_by_cause: [{ cause: "candidate", count: 1 }, { cause: "edition_unverified", count: 1 }],
          edition_unverified: 1,
          stores_not_complete: 1,
        },
      });
    }

    if (path.endsWith("/api/product-intel/prices")) {
      const brand = url.searchParams.get("brand") || "";
      const status = url.searchParams.get("status") || "";
      const position = url.searchParams.get("position") || "";
      let rows = fixture.priceRows;
      if (brand) rows = rows.filter((row) => row.brand_key === brand);
      if (status) rows = rows.filter((row) => row.status === status);
      if (position) rows = rows.filter((row) => (row.positions || []).includes(position));
      const verification = {
        barcode: 620,
        rule: 48,
        reviewer: 0,
        total: 668,
        stores_with_verified: 2,
        stores_total: 3,
      };
      // ?snapshot=1 returns the whole catalogue in one payload, which is what
      // the browser filters locally.
      const snapshot = url.searchParams.get("snapshot") === "1";
      return json(route, {
        trust_mode: "strict",
        matching_coverage: { count: 2, denominator: 5, pct: 40 },
        verification,
        rows,
        values: [],
        columns: [],
        total: rows.length,
        page: 1,
        pageSize: snapshot ? rows.length : Number(url.searchParams.get("pageSize") || 50),
        pages: 1,
        filter_options: {
          brands: [...new Set(fixture.priceRows.map((row) => row.brand_key))],
          stores: fixture.stores.map((store) => ({ id: store.id, domain: store.domain, is_own: Boolean(store.is_own) })),
          families: [...new Set(fixture.priceRows.map((row) => row.family_key))],
        },
      });
    }

    if (path.includes("/api/product-intel/prices/")) {
      const productId = path.split("/").pop();
      // 1.5 fixtures: simulate the two failure shapes the offers bug produced.
      if ((options.failOffersFor || []).includes(String(productId))) {
        return json(route, { error: "offers unavailable" }, 500);
      }
      if ((options.emptyOffersFor || []).includes(String(productId))) {
        return json(route, { product_id: productId, name: "", variants: [] });
      }
      const row = fixture.priceRows.find((item) => String(item.id) === String(productId));
      return json(route, { product_id: productId, name: row?.name || "", variants: row?.variants || [] });
    }

    if (path.endsWith("/api/product-intel/brands")) {
      const brand = url.searchParams.get("brand");
      if (brand) {
        return json(route, {
          brand_key: brand,
          label: fixture.brandRows.find((row) => row.brand_key === brand)?.label || brand,
          stores: [
            {
              store_id: "s-own",
              store_domain: "cosmetics.lk",
              is_own: true,
              marker: null,
              products: [
                { id: "v1", title: "CeraVe SA Smoothing Cleanser 473ml", variant_text: null, effective_price_lkr: 15950, currency: "LKR", stock_state: "in_stock", source_url: null, observed_at: "2026-11-25T08:10:00Z" },
              ],
            },
            {
              store_id: "s-kiki",
              store_domain: "kikibeauty.lk",
              is_own: false,
              marker: null,
              products: [
                { id: "o1", title: "CeraVe SA Smoothing Cleanser 473ml", variant_text: null, effective_price_lkr: 14000, currency: "LKR", stock_state: "in_stock", source_url: "https://kikibeauty.lk/product/cerave", observed_at: "2026-11-25T08:10:00Z" },
              ],
            },
          ],
        });
      }
      // As in the real route: only brands we carry, whatever the URL says.
      let rows = fixture.brandRows.filter((row) => row.carried);

      // CHECKPOINT 15 A2: the real route groups by COMPETITOR presence and sorts by
      // reach. The mock answers the same contract, so a test that relies on the
      // grouping exercises the same shape the server returns.
      const group = url.searchParams.get("group") || "competitor";
      const withPresence = rows.filter((row) => Number(row.competitor_stores_carrying || 0) > 0);
      if (group === "competitor") rows = withPresence;
      else if (group === "none") rows = rows.filter((row) => Number(row.competitor_stores_carrying || 0) === 0);
      const q = (url.searchParams.get("q") || "").toLowerCase();
      if (q) rows = rows.filter((row) => `${row.label} ${row.brand_key}`.toLowerCase().includes(q));
      if (!url.searchParams.get("sort")) {
        rows = [...rows].sort(
          (left, right) =>
            Number(right.competitor_stores_carrying || 0) - Number(left.competitor_stores_carrying || 0) ||
            Number(right.total_products || 0) - Number(left.total_products || 0) ||
            String(left.label).localeCompare(String(right.label)),
        );
      }
      const allRows = fixture.brandRows;
      return json(route, {
        rows,
        total: rows.length,
        page: 1,
        pageSize: 50,
        pages: 1,
        group,
        group_counts: {
          competitor: allRows.filter((row) => Number(row.competitor_stores_carrying || 0) > 0).length,
          none: allRows.filter((row) => Number(row.competitor_stores_carrying || 0) === 0).length,
          all: allRows.length,
        },
        priority_brands: PRIORITY_BRANDS,
        store_brand_exclusions: { keys: [], labels: [], products: 0, by_key: [] },
        filter_options: {
          stores: fixture.stores.map((store) => ({ id: store.id, domain: store.domain, is_own: Boolean(store.is_own) })),
          states: ["products_found", "brand_page_only", "not_detected", "could_not_verify"],
        },
      });
    }

    if (path.endsWith("/api/product-intel/changes")) {
      const offerId = url.searchParams.get("offer_id");
      if (offerId) {
        return json(route, {
          offer: { id: offerId, title: "CeraVe SA Smoothing Cleanser 473ml", source_url: "https://kikibeauty.lk/product/cerave" },
          snapshot_count: 4,
          history: [
            { id: "h1", observed_at: "2026-11-01T00:00:00Z", current_value: { price: 16500 } },
            { id: "h2", observed_at: "2026-11-08T00:00:00Z", current_value: { price: 16000 } },
            { id: "h3", observed_at: "2026-11-15T00:00:00Z", current_value: { price: 15000 } },
            { id: "h4", observed_at: "2026-11-22T00:00:00Z", current_value: { price: 14000 } },
          ],
        });
      }
      return json(route, {
        rows: fixture.changeRows,
        total: fixture.changeRows.length,
        page: 1,
        pageSize: 50,
        pages: 1,
        event_counts: fixture.changeRows.reduce((counts, row) => {
          counts[row.event_type] = (counts[row.event_type] || 0) + 1;
          return counts;
        }, {}),
        filter_options: { events: ["price_decrease", "sold_out"], stores: [{ id: "s-kiki", domain: "kikibeauty.lk" }], brands: ["cerave", "keune"] },
        // CHECKPOINT 10 C.2: a store with a small verified tracked slice, so the
        // page must explain why few price changes exist.
        tracked_small_slices: [
          { store_id: "s-bh", domain: "beautyharbour.lk", tracked_urls: 5 },
        ],
        tracked_note: "tracked from verified matches only",
        small_slice_threshold: 50,
      });
    }

    if (path.endsWith("/api/product-intel/review") && method === "GET") {
      const params = url.searchParams;
      const wantView = params.get("view") === "decided" ? "decided" : "pending";
      const reason = params.get("reason") || "";
      const source = wantView === "decided" ? decided : review;
      const filtered = reason ? source.filter((row) => row.reason === reason) : source;
      const reasonCounts = {};
      for (const row of source) reasonCounts[row.reason] = (reasonCounts[row.reason] || 0) + 1;
      return json(route, {
        view: wantView,
        rows: filtered,
        total: filtered.length,
        page: 1,
        pageSize: 50,
        pages: 1,
        filter_options: {
          reasons: [...new Set(source.map((row) => row.reason))],
          reason_counts: reasonCounts,
        },
        counts: { pending: review.length, decided_by_rules: decided.length },
        recent_decisions: { confirmed_by_rule: 48, barcode_match: 620, below_threshold: 431 },
      });
    }
    if (path.endsWith("/undo") && path.includes("/api/product-intel/review/") && method === "POST") {
      const id = path.split("/").slice(-2)[0];
      const index = decided.findIndex((item) => item.id === id);
      if (index === -1) return json(route, { error: "Match not found" }, 404);
      const [row] = decided.splice(index, 1);
      review = [{ ...row, system_rule: null, reason: "re_review" }, ...review];
      return json(route, { match: { ...row, state: "pending", system_rule: null } });
    }

    if (path.includes("/api/product-intel/review/") && method === "POST") {
      const id = path.split("/").pop();
      const row = review.find((item) => item.id === id);
      if (!row) return json(route, { error: "Match not found" }, 404);
      const body = request.postDataJSON();
      if (body.decision === "confirm" && row.barcode_conflict) {
        return json(route, { error: "Confirm Match is disabled on a barcode conflict" }, 400);
      }
      if (body.decision === "confirm") {
        review = review.filter((item) => item.id !== id);
        return json(route, { match: { ...row, state: "accepted", confidence: "confirmed" }, audit: { id: "a1", reviewer_id: user.id } });
      }
      if (body.decision === "undo") {
        return json(route, { match: row, audit: { id: "a-undo", reviewer_id: user.id } });
      }
      review = review.filter((item) => item.id !== id);
      return json(route, { match: { ...row, state: body.decision === "reject" ? "rejected" : "sibling" }, audit: { id: "a2", reviewer_id: user.id } });
    }

    if (path.endsWith("/api/product-intel/version")) {
      return json(route, { version: "e2e-version-1" });
    }

    if (path.endsWith("/api/product-intel/stores")) {
      const tracked = { "s-kiki": 21, "s-bh": 5, "s-own": 0 };
      return json(route, {
        // The count is attached per row, which is what the Scan popup reads.
        stores: fixture.stores.map((store) => ({
          ...store,
          tracked_urls: tracked[store.id] || 0,
        })),
        tracked_urls: tracked,
        tracked_note: "tracked from verified matches only",
        scans: [
          {
            id: "scan-1",
            mode: "full_catalogue",
            scope: "full_catalogue",
            status: "complete",
            triggered_by: user.id,
            created_at: "2026-11-25T08:00:00Z",
            // A store that has never been scanned has no latest scan.
            stores: fixture.stores.filter((store) => store.latest).map((store) => ({
              id: `ss-${store.id}`,
              store_id: store.id,
              domain: store.domain,
              status: store.latest.status,
              scope: store.latest.scope,
              records_read: store.latest.records_read,
              duration_sec: store.latest.duration_sec,
              errors: store.latest.errors,
            })),
            duration_sec: 240,
            request_count: 11,
            cost_usd: 0,
            errors: 1,
          },
        ],
        apify_cap_usd: 0,
        wake_enabled: false,
      });
    }

    if (path.endsWith("/api/product-intel/scans/estimate")) {
      return json(route, {
        stores: fixture.stores,
        first_scan: false,
        apify_cap_usd: 0,
        wake_enabled: false,
      });
    }

    if (path.endsWith("/api/product-intel/scans") && method === "POST") {
      const body = request.postDataJSON();
      scan = {
        id: "scan-1",
        mode: body.mode,
        scope: body.scope,
        status: fixture.scanStatus === "failed" ? "failed" : "runqueue",
        created_at: "2026-11-25T09:00:00Z",
        requested_store_ids: body.storeIds,
      };
      return json(route, {
        scan: { ...scan, status: "queued" },
        stores: body.storeIds.map((id) => ({ id: `ss-${id}`, store_id: id, status: "queued", scope: body.scope })),
        jobs_created: body.storeIds.length,
        wake: { enabled: false, reason: "Product Intel wake is disabled in this build." },
      }, 201);
    }

    if (path.includes("/api/product-intel/scans/") && path.endsWith("/stop") && method === "POST") {
      return json(route, { scan: { id: "scan-1", status: "stopped" } });
    }

    if (path.includes("/api/product-intel/scans/") && method === "GET") {
      const failed = fixture.scanStatus === "failed";
      return json(route, {
        scan: {
          id: "scan-1",
          mode: "full_catalogue",
          scope: "full_catalogue",
          status: failed ? "failed" : "complete",
          created_at: "2026-11-25T09:00:00Z",
          stop_requested_at: null,
        },
        stores: fixture.stores.map((store) => ({
          id: `ss-${store.id}`,
          store_id: store.id,
          domain: store.domain,
          status: failed && store.is_own ? "failed" : "complete",
          scope: "full_catalogue",
          records_read: store.products,
          duration_sec: store.duration_sec,
          errors: failed && store.is_own ? [{ class: "http_403", message: "blocked" }] : [],
          error_class: failed && store.is_own ? "http_403" : null,
        })),
        jobs: [],
      });
    }

    return json(route, { error: "Unhandled Product Intel mock" }, 500);
  });
}

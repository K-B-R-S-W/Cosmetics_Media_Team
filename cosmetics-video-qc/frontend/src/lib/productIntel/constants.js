export const PRODUCT_INTEL_TABS = [
  { id: "overview", label: "Overview" },
  { id: "prices", label: "Price Comparison" },
  { id: "brands", label: "Brand Presence" },
  { id: "changes", label: "Price Changes" },
  { id: "review", label: "Review Queue" },
  { id: "stores", label: "Stores & Scans" },
];

export const TAB_IDS = PRODUCT_INTEL_TABS.map((tab) => tab.id);

// One matching mode: only verified data counts. Kept as a label so any surface
// that names the mode reads from one place, never from a URL parameter.
export const MATCH_MODE = { id: "strict", label: "Verified only" };

export const RECORD_STATUS = {
  matched: "Matched",
  no_comparable_offer: "No comparable offer",
  could_not_verify: "Could not verify",
  excluded: "Excluded",
};

export const STORE_STATUS = {
  complete: "Complete",
  partial: "Partial",
  blocked: "Blocked",
  failed: "Failed",
  not_checked: "Not checked",
  queued: "Queued",
  running: "Running",
};

export const SCOPE_LABELS = {
  full_catalogue: "Full catalogue",
  brand_scoped: "Brand-scoped",
  tracked: "Tracked",
};

export const MODE_LABELS = {
  full_catalogue: "Full Catalogue Discovery",
  tracked: "Tracked Product Refresh",
};

export const EVENT_LABELS = {
  new_product: "New product",
  price_increase: "Price increase",
  price_decrease: "Price decrease",
  discount_started: "Discount started",
  discount_ended: "Discount ended",
  sold_out: "Sold out",
  back_in_stock: "Back in stock",
  removed_product: "Removed product",
};

// Stock events carry no price change, so the UI shows the stock transition
// instead of a meaningless "LKR 0 (0.0%)".
export const STOCK_EVENT_TYPES = new Set(["sold_out", "back_in_stock"]);

const STOCK_WORD = { in_stock: "In stock", out_of_stock: "Out of stock", unknown: "Unknown" };

export function stockTransition(eventType, previousStock, currentStock) {
  const before = STOCK_WORD[previousStock] || null;
  const after = STOCK_WORD[currentStock] || null;
  if (eventType === "sold_out") return `${before || "In stock"} → ${after || "Out of stock"}`;
  if (eventType === "back_in_stock") return `${before || "Out of stock"} → ${after || "In stock"}`;
  if (before && after) return `${before} → ${after}`;
  return after || before || "—";
}

export const CONFIDENCE_LABELS = {
  barcode_verified: "Barcode-verified",
  confirmed: "Confirmed",
  manufacturer_code: "Manufacturer code",
  name_strong: "Name match (Strong)",
  name_medium: "Name match (Medium)",
  name_weak: "Name match (Weak)",
  barcode_conflict: "Barcode conflict",
};

export const REASON_LABELS = {
  barcode_conflict: "Barcode conflict",
  edition_unverified: "Edition unverified",
  size_ambiguous: "Size ambiguous",
  medium_name: "Medium name match",
  weak_name: "Weak name match",
  strong_name: "Strong name match",
  re_review: "Re-review",
  barcode: "Barcode",
  manufacturer_code: "Manufacturer code",
};

export const REVIEW_REASON_ORDER = {
  barcode_conflict: 0,
  edition_unverified: 1,
  size_ambiguous: 2,
  medium_name: 3,
  weak_name: 4,
  strong_name: 5,
  re_review: 6,
};

export const REVIEW_REASON_OPTIONS = [
  "barcode_conflict",
  "edition_unverified",
  "size_ambiguous",
  "medium_name",
  "weak_name",
  "strong_name",
  "re_review",
];

export const STORE_ROUTE_LABELS = {
  shopify_feed: "Shopify feed",
  shopify_feed_country_lk: "Shopify feed (country=LK)",
  woo_store_api: "WooCommerce Store API",
  custom_jsonld: "Custom JSON-LD",
  custom_visible_price: "Custom visible price",
};

export const PLATFORM_LABELS = {
  shopify: "Shopify",
  woocommerce: "WooCommerce",
  custom: "Custom",
};

export const BRAND_SOURCE_LABELS = {
  vendor: "Vendor field",
  brand_taxonomy: "Brand taxonomy",
  title_derived: "Title-derived",
  category_derived: "Category-derived",
  jsonld_brand: "JSON-LD brand",
  unknown: "Unknown",
};

export const BARCODE_SOURCE_LABELS = {
  feed: "Feed",
  js: ".js endpoint",
  none: "None",
};

export const STOCK_SOURCE_LABELS = {
  feed: "Feed",
  country_lk_feed: "country=LK feed",
  js: ".js endpoint",
  page: "Page",
  jsonld: "JSON-LD",
  unknown: "Unknown",
};

export const STOCK_LABELS = {
  in_stock: "In stock",
  out_of_stock: "Out of stock",
  unknown: "Unknown",
};

export const EDITION_LABELS = {
  same: "Same",
  not_stated: "Not stated",
  unverified: "Unverified",
  mismatch: "Mismatch",
};

export const POSITION_LABELS = {
  competitor_cheaper: "Competitor cheaper",
  tie: "Within tolerance",
  we_cheapest: "We’re cheapest",
};

export const TERMINAL_SCAN_STATUSES = new Set([
  "complete",
  "partial",
  "blocked",
  "failed",
  "stopped",
]);

export const ACTIVE_SCAN_STATUSES = new Set(["queued", "running"]);

export const DEFAULT_PAGE_SIZE = 50;
export const PAGE_SIZES = [25, 50, 100];
export const LOW_SAMPLE = 10;
export const STALE_AFTER_DAYS = 7;
export const HISTORY_SNAPSHOTS = 4;

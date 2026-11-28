import { BarChart3, Clock, GitCompareArrows, Tag } from "lucide-react";

/**
 * The four Product Intel tabs. `icon` is the lucide component the tab bar draws;
 * it is the same icon-with-label-with-count treatment Competitor Intel uses.
 */
export const PRODUCT_INTEL_TABS = [
  { id: "prices", label: "Price Comparison", icon: Tag },
  { id: "brands", label: "Brand Presence", icon: BarChart3 },
  { id: "changes", label: "Price Changes", icon: Clock },
  { id: "review", label: "Review Queue", icon: GitCompareArrows },
];

export const TAB_IDS = PRODUCT_INTEL_TABS.map((tab) => tab.id);

// Old bookmarks must open a real tab, never an error. The Overview and Stores
// tabs were removed in CHECKPOINT 11 E; their URLs land on Price Comparison,
// which now carries the verification line the Overview used to show.
export const LEGACY_TAB_ALIASES = {
  overview: "prices",
  stores: "prices",
  prices: "prices",
  brands: "brands",
  changes: "changes",
  review: "review",
};

export function resolveTab(value) {
  const key = String(value || "").toLowerCase();
  return LEGACY_TAB_ALIASES[key] || "prices";
}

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
  full_catalogue: "Full catalogue",
  tracked: "Tracked",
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

// The precise causes the final rule model records in decision_detail. The queue
// shows only the two that genuinely need a person; everything else is decided.
export const DECISION_DETAIL_LABELS = {
  // CHECKPOINT 11C: the audit guards and the owner's 11B-5 routing.
  review_owner_audit_wrong: "Your audit marked this wrong",
  review_duration_conflict: "Different duration claim",
  review_variant_line_word: "Variant word on one side only",
  review_unsized_large_gap: "No size stated and the gap is over 40%",
  review_large_gap_name_only: "Name-only match and the gap is over 60%",
  barcode_match: "Barcode matched",
  barcode_conflict: "Different barcodes",
  confirmed_by_rule: "Confirmed by rule",
  ambiguous_name: "Could be two products",
  size_unknown: "Size not stated",
  below_threshold: "Name too different",
  size_conflict: "Different size",
  form_conflict: "Different product type",
  number_conflict: "Different number",
  variant_conflict: "Different shade",
  bundle_conflict: "Bundle against single item",
  no_longer_candidate: "No longer a candidate",
};

export const REVIEW_DETAIL_ORDER = {
  review_owner_audit_wrong: 0,
  review_duration_conflict: 1,
  review_variant_line_word: 2,
  review_unsized_large_gap: 3,
  review_large_gap_name_only: 4,
  barcode_conflict: 5,
  ambiguous_name: 6,
  size_unknown: 7,
  size_conflict: 8,
  form_conflict: 9,
  variant_conflict: 10,
  number_conflict: 11,
  bundle_conflict: 12,
  below_threshold: 13,
  confirmed_by_rule: 14,
  barcode_match: 15,
  no_longer_candidate: 16,
};

// What a person can be asked about after the rules ran. A weak or medium name
// is not a question for a human any more, so it is absent here.
export const REVIEW_DETAIL_OPTIONS = [
  "barcode_conflict",
  "ambiguous_name",
  "size_unknown",
];


export const REVIEW_REASON_ORDER = {
  review_owner_audit_wrong: 0,
  review_duration_conflict: 1,
  review_variant_line_word: 2,
  review_unsized_large_gap: 3,
  review_large_gap_name_only: 4,
  barcode_conflict: 5,
  ambiguous_name: 6,
  size_unknown: 7,
  edition_unverified: 8,
  size_ambiguous: 9,
  medium_name: 10,
  weak_name: 11,
  strong_name: 12,
  re_review: 13,
  below_threshold: 14,
  size_conflict: 15,
  form_conflict: 16,
  variant_conflict: 17,
  number_conflict: 18,
  bundle_conflict: 19,
  confirmed_by_rule: 20,
  barcode_match: 21,
  no_longer_candidate: 22,
};

/**
 * Plain-language text for every review reason, so the queue never shows an
 * internal key (CHECKPOINT 11C 1.6). The five `review_*` reasons come from the
 * audit guards and the owner's 11B-5 routing.
 */
export const REVIEW_REASON_LABELS = {
  review_owner_audit_wrong: "Your audit marked this pair wrong",
  review_duration_conflict: "Different duration claim (for example 72h and 48h)",
  review_variant_line_word: "Variant word on one side only (Light, Restoring, Night)",
  review_unsized_large_gap: "Competitor lists no size and the price gap is over 40%",
  review_large_gap_name_only: "Matched by name only and the price gap is over 60%",
  barcode_conflict: "Both barcodes are valid but different",
  ambiguous_name: "The offer could match more than one of our products",
  size_unknown: "One side does not state a size",
  edition_unverified: "One side does not state a country edition",
  size_ambiguous: "More than one size could apply",
  medium_name: "The names match only partly",
  weak_name: "The names barely match",
  strong_name: "The names match strongly",
  re_review: "The evidence changed since it was decided",
  below_threshold: "The names do not match closely enough",
  size_conflict: "The sizes are different",
  form_conflict: "Different product form",
  variant_conflict: "Different variant, shade or scent",
  number_conflict: "A number differs (SPF, percentage or shade)",
  bundle_conflict: "One side is a set or bundle",
  confirmed_by_rule: "Confirmed by a rule",
  barcode_match: "Barcodes equal",
  no_longer_candidate: "No longer a candidate",
};

export const REVIEW_REASON_OPTIONS = [
  "review_owner_audit_wrong",
  "review_duration_conflict",
  "review_variant_line_word",
  "review_unsized_large_gap",
  "review_large_gap_name_only",
  "barcode_conflict",
  "edition_unverified",
  "size_ambiguous",
  "medium_name",
  "weak_name",
  "strong_name",
  "re_review",
];


export function detailLabel(detail) {
  if (!detail) return "No detail";
  // CHECKPOINT 11C 1.6: one label for a reason, wherever it is shown. The filter
  // dropdown and a queue row must never word the same cause differently.
  return (
    REVIEW_REASON_LABELS[detail] ||
    DECISION_DETAIL_LABELS[detail] ||
    REASON_LABELS[detail] ||
    "Other"
  );
}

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

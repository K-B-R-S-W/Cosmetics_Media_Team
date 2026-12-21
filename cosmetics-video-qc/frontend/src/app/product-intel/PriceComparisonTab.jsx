"use client";

import { BRAND } from "@/lib/brand";
import { useCallback, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Filter as FilterIcon,
  RefreshCw,
  Search as SearchIcon,
  X,
} from "lucide-react";

import {
  getPrices,
  getPricesSnapshot,
  getProductOffers,
  unwrapCached,
} from "@/lib/productIntel/api.js";
import {
  RECORD_STATUS,
  STOCK_LABELS,
} from "@/lib/productIntel/constants.js";
import {
  filterPriceRows,
  paginate,
  pricePositionCounts,
  sortPriceRows,
} from "@/lib/productIntel/filters.js";
import { fromCompactPayload } from "@/lib/productIntel/priceRows.js";
import {
  formatAge,
  formatGap,
  formatLkr,
  formatNumber,
} from "@/lib/productIntel/format.js";
import { primarySize, sizeLabel, variantBadge } from "@/lib/productIntel/text.js";
import { PRIORITY_LABELS, PRIORITY_ORDER } from "@/lib/productIntel/offerStatus.js";
import { OfferStatusTag, PriorityTag } from "./StatusTags";
import CheckPricePanel from "./CheckPricePanel.jsx";
import SearchStoresPanel from "./SearchStoresPanel.jsx";
import SuspectFlags from "./SuspectFlags.jsx";
import ProductThumb from "./ProductThumb";
import { PRIMARY_BUTTON_STYLE } from "./ProductIntelHeader";
import SearchInput from "./SearchInput";
import useCachedResource from "./useCachedResource";

const PAGE_SIZE = 50;

/**
 * The five position chips.
 *
 * CHECKPOINT 13 D15.5. These are EXCLUSIVE and they add up to "All":
 *
 *   All                 every row the snapshot returned (the table's base)
 *   Competitor cheaper  the cheapest available offer is >2% below our price
 *   Within tolerance    the cheapest available offer is within ±2%
 *   We're cheapest      the cheapest available offer is >2% above our price
 *   No offer in stock   accepted matches exist, but none is in stock and current
 *   No competitor offer no accepted match at all
 *
 * The definitions live in `pricePositionClass` (lib/productIntel/filters.js) and
 * the table filters with the SAME function, so a chip's count is exactly the
 * number of rows it shows. `pricePositionCounts` is the only counter.
 */
const POSITION_CHIPS = [
  { value: "", label: "All", className: "all" },
  { value: "competitor_cheaper", label: "Competitor cheaper" },
  { value: "tie", label: "Within tolerance" },
  { value: "we_cheapest", label: "We're cheapest" },
  { value: "no_stock", label: "No offer in stock" },
  { value: "no_offer", label: "No competitor offer" },
];

/** A human label for a family key, never the internal "brand|tokens" form. */
function familyLabel(key) {
  const text = String(key || "");
  const [brand, ...rest] = text.split("|");
  const title = rest.join(" ").trim();
  if (!title) return String(brand || "").replace(/\b\w/g, (char) => char.toUpperCase());
  const pretty = title.replace(/\b\w/g, (char) => char.toUpperCase());
  return brand ? `${String(brand).replace(/\b\w/g, (c) => c.toUpperCase())} · ${pretty}` : pretty;
}

/** An internal "_1"-style SKU is a key, not a product code, so it is not shown. */
function showSku(sku) {
  const text = String(sku || "");
  return /^_+\d+$/.test(text) ? "" : text;
}

function FilterSelect({ label, value, onChange, options }) {
  return (
    <label className="pi-filter-field">
      <span className="pi-field-label">{label}</span>
      <select
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="pi-control"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function SortHeader({ label, column, sort, dir, onSort, numeric = false }) {
  const active = sort === column;
  return (
    <th
      className={numeric ? "pi-num" : undefined}
      aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"}
    >
      <button
        type="button"
        className="pi-table-sort"
        data-active={active ? "true" : "false"}
        onClick={() => onSort(column)}
        title={`Sort by ${label}`}
        aria-label={`Sort by ${label}${active ? `, ${dir === "asc" ? "ascending" : "descending"}` : ""}`}
      >
        {label}
        {active ? (
          <span className="pi-sort-arrow" aria-hidden="true">
            {dir === "asc" ? <ArrowUp size={11} /> : <ArrowDown size={11} />}
          </span>
        ) : null}
      </button>
    </th>
  );
}

function StockWords({ value }) {
  return <>{STOCK_LABELS[value] || "Unknown"}</>;
}

/** The gap pill: an arrow, the amount, the percentage, one tint. */
function GapPill({ row }) {
  if (row.difference_lkr === null || row.difference_lkr === undefined) {
    return (
      <span className="pi-gap-pill" data-tone="none">
        —
      </span>
    );
  }
  const pct = Number(row.gap_pct);
  const tone = !Number.isFinite(pct)
    ? "none"
    : pct < -2
      ? "cheaper"
      : pct > 2
        ? "cheapest"
        : "tie";
  return (
    <span className="pi-gap-pill" data-tone={tone}>
      {Number(row.difference_lkr) < 0 ? <ArrowDown size={11} /> : Number(row.difference_lkr) > 0 ? <ArrowUp size={11} /> : null}
      {formatGap(row.difference_lkr, row.gap_pct)}
    </span>
  );
}

/** One offer row inside an expanded variant card. No ids. */
function OfferRow({ offer, onReview }) {
  return (
    <tr style={{ opacity: offer.available ? 1 : 0.68 }}>
      <td>
        <div style={{ display: "flex", gap: 9, alignItems: "center" }}>
          <ProductThumb name={offer.title} url={offer.image_url} size={26} />
          <span style={{ color: "#fff", fontWeight: 600 }}>{offer.store_domain}</span>
        </div>
      </td>
      <td style={{ minWidth: 200 }}>
        <div
          style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 320 }}
          title={offer.title}
        >
          {offer.title}
          <SuspectFlags flags={offer.flags} max={2} />
          {offer.flags?.length && offer.match_id ? (
            <button
              type="button"
              className="pi-link-button"
              onClick={() => onReview(offer.match_id)}
              data-testid={`review-match-${offer.match_id}`}
            >
              Review this match
            </button>
          ) : null}
        </div>
      </td>
      <td className="pi-num">
        <div style={{ color: "#fff" }}>{formatLkr(offer.effective_price_lkr)}</div>
        {offer.sale_price_text && offer.regular_price_text ? (
          <div className="pi-small" style={{ textDecoration: "line-through", color: "var(--text-muted)" }}>
            {formatLkr(offer.regular_price_text)}
          </div>
        ) : null}
      </td>
      <td className="pi-num">
        {offer.difference_lkr === null ? "—" : formatGap(offer.difference_lkr, offer.difference_pct)}
      </td>
      <td>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
          <OfferStatusTag status={offer.status} testId={`offer-status-${offer.id}`} />
          {offer.back_in_stock ? <span className="pi-tag pi-tag-live">Back in stock</span> : null}
        </div>
      </td>
      <td className="pi-small" style={{ whiteSpace: "nowrap" }}>{formatAge(offer.observed_at)}</td>
      <td style={{ textAlign: "right" }}>
        {offer.source_url ? (
          <a
            href={offer.source_url}
            target="_blank"
            rel="noreferrer"
            aria-label={`Open ${offer.store_domain} in a new tab`}
            title="Open listing"
            style={{ color: "var(--accent)", display: "inline-flex" }}
          >
            <ExternalLink size={13} />
          </a>
        ) : null}
      </td>
    </tr>
  );
}

function VerificationLine({ verified }) {
  if (!verified) return null;
  const stores = verified.stores_with_verified ?? 0;
  const total = verified.stores_total ?? 0;
  return (
    <div className="pi-notice pi-notice-info" style={{ marginTop: 10 }} data-testid="verified-basis">
      <strong style={{ color: "#fff" }}>{formatNumber(verified.total ?? 0)} verified matches across {stores} of {total} stores.</strong>{" "}
      {formatNumber(verified.barcode ?? 0)} by barcode, {formatNumber(verified.rule ?? 0)} confirmed by rule,{" "}
      {formatNumber(verified.reviewer ?? 0)} confirmed by a reviewer. Price is never used to match.
    </div>
  );
}

export default function PriceComparisonTab({ params, setParams, refreshKey, onScan, skeleton }) {
  const [expanded, setExpanded] = useState(new Set());
  const [offerCache, setOfferCache] = useState({});
  const [loadingOffers, setLoadingOffers] = useState({});
  const [offerErrors, setOfferErrors] = useState({});
  const [moreOpen, setMoreOpen] = useState(false);
  const [checkTarget, setCheckTarget] = useState(null);
  const [checkLink, setCheckLink] = useState("");
  const [searchTarget, setSearchTarget] = useState(null);

  const loadCatalogue = useCallback((options = {}) => getPricesSnapshot(options), []);
  const catalogue = useCachedResource(`prices-catalogue#${refreshKey}`, loadCatalogue, {
    initial: null,
  });
  const fallbackQuery = useMemo(() => {
    const search = new URLSearchParams(params);
    search.delete("trust");
    return search;
  }, [params]);
  const loadFallback = useCallback((options = {}) => getPrices(fallbackQuery, options), [fallbackQuery]);
  const fallback = useCachedResource(
    `prices?${fallbackQuery.toString()}#${refreshKey}`,
    loadFallback,
    { initial: null, enabled: Boolean(catalogue.error && !catalogue.data) },
  );

  const compact = useMemo(() => {
    if (!catalogue.data) return null;
    if (Array.isArray(catalogue.data.rows)) return catalogue.data;
    return fromCompactPayload(catalogue.data);
  }, [catalogue.data]);

  const data = compact || fallback.data;
  const loading = catalogue.loading && fallback.loading;
  const error = data ? null : catalogue.error || fallback.error;
  const reload = () => {
    catalogue.reload();
    fallback.reload();
  };

  const allRows = useMemo(() => data?.rows || [], [data]);
  const options = data?.filter_options || { brands: [], stores: [], families: [] };
  const verified = data?.verification || null;

  const sort = params.get("sort") || "gap_pct";
  const dir = params.get("dir") || "asc";
  const position = params.get("position") || "";

  // ONE counter, one base, one rule. The chips are exclusive and sum to All.
  const chipCounts = useMemo(() => pricePositionCounts(allRows), [allRows]);

  const local = useMemo(() => {
    if (!allRows.length) return { rows: [], total: 0, page: 1, pageSize: PAGE_SIZE, pages: 1 };
    const filtered = filterPriceRows(allRows, {
      brand: params.get("brand") || "",
      store: params.get("store") || "",
      status: params.get("status") || "",
      priority: params.get("priority") || "",
      suspect: params.get("suspect") || "",
      position,
      stock: params.get("stock") || "",
      minGap: params.get("minGap") ? Number(params.get("minGap")) : null,
      family: params.get("family") || "",
      q: params.get("q") || "",
    });
    const sorted = sortPriceRows(filtered, sort, dir);
    return paginate(sorted, params.get("page") || 1, PAGE_SIZE);
  }, [allRows, params, position, sort, dir]);

  const rows = local.rows || [];
  // D2: Edition is no longer part of the Price Comparison UI, so it is not a filter
  // either. Matching logic and the data layer still carry `editions`; only this tab
  // stopped offering it.
  const moreFilters = ["stock", "status", "family", "minGap"];

  // Active filters as removable chips under the controls.
  const activeFilters = useMemo(() => {
    const list = [];
    const brand = params.get("brand");
    if (brand) list.push({ key: "brand", label: `Brand: ${brand}`, value: brand });
    const store = params.get("store");
    if (store) {
      const match = (options.stores || []).find((item) => String(item.id) === String(store));
      list.push({ key: "store", label: `Store: ${match?.domain || store}`, value: store });
    }
    if (params.get("suspect")) list.push({ key: "suspect", label: "Suspect matches only", value: "1" });
    const q = params.get("q");
    if (q) list.push({ key: "q", label: `Search: "${q}"`, value: q });
    const chip = POSITION_CHIPS.find((item) => item.value && item.value === position);
    if (chip) list.push({ key: "position", label: `Position: ${chip.label}`, value: position });
    const stock = params.get("stock");
    if (stock) list.push({ key: "stock", label: `Stock: ${STOCK_LABELS[stock] || stock}`, value: stock });
    const status = params.get("status");
    if (status) list.push({ key: "status", label: `Status: ${RECORD_STATUS[status] || status}`, value: status });
    const priority = params.get("priority");
    if (priority) list.push({ key: "priority", label: `Priority: ${PRIORITY_LABELS[priority] || priority}`, value: priority });
    const family = params.get("family");
    if (family) list.push({ key: "family", label: `Family: ${familyLabel(family)}`, value: family });
    const minGap = params.get("minGap");
    if (minGap) list.push({ key: "minGap", label: `Min gap: ${minGap}%`, value: minGap });
    return list;
  }, [params, options.stores, position]);

  const hasFilters = activeFilters.length > 0;
  const moreActive = moreFilters.filter((key) => params.get(key)).length;

  const suspectProducts = useMemo(
    () => allRows.filter((row) => row.suspect_matches > 0).length,
    [allRows],
  );

  /** The Review Queue opens that one match; the filters here are kept. */
  function reviewMatch(matchId) {
    setParams({ tab: "review", match: matchId });
  }

  function update(next) {
    setParams({ ...next, page: "1" });
  }

  function removeFilter(key) {
    setParams({ [key]: "", page: "1" });
  }

  function clearAll() {
    setParams({
      brand: "",
      store: "",
      status: "",
      priority: "",
      suspect: "",
      position: "",
      stock: "",
      family: "",
      minGap: "",
      q: "",
      page: "1",
    });
  }

  function onSort(column) {
    const nextDir = sort === column && dir === "asc" ? "desc" : "asc";
    setParams({ sort: column, dir: nextDir });
  }

  function toggle(id) {
    const opening = !expanded.has(id);
    setExpanded((current) => {
      const next = new Set(current);
      if (opening) next.add(id);
      else next.delete(id);
      return next;
    });
    if (opening) loadOffers(id);
  }

  async function loadOffers(productId, { force = false } = {}) {
    if (!force && (offerCache[productId] || loadingOffers[productId])) return;
    setLoadingOffers((current) => ({ ...current, [productId]: true }));
    setOfferErrors((current) => {
      if (!current[productId]) return current;
      const next = { ...current };
      delete next[productId];
      return next;
    });
    try {
      // CHECKPOINT 13 D15.3: `getProductOffers` returns the cache envelope
      // `{ data, status, at }`. Reading `.variants` off the envelope was always
      // `undefined`, so the detail call could never fill an expansion — the
      // exposed symptom was "Loading offers…" followed by a blank area.
      const payload = unwrapCached(await getProductOffers(productId));
      const variants = payload?.variants || [];
      // Cache the response even when it carries no variants: an empty answer is a
      // real answer, and re-requesting it on every expand would hammer the route.
      setOfferCache((current) => ({ ...current, [productId]: variants }));
    } catch (failure) {
      setOfferErrors((current) => ({ ...current, [productId]: failure.message }));
    } finally {
      setLoadingOffers((current) => ({ ...current, [productId]: false }));
    }
  }

  function onProductChanged(productId) {
    if (offerCache[productId]) loadOffers(productId, { force: true });
    reload();
  }

  if (loading && !data) {
    return skeleton || <div data-testid="prices-loading" className="pi-muted" style={{ padding: 24 }}>Loading price comparison…</div>;
  }
  if (error && !data) {
    return (
      <div role="alert" className="pi-notice pi-notice-error" style={{ marginTop: 16 }}>
        {error.message}{" "}
        <button type="button" className="pi-link-button" onClick={reload}>Retry</button>
      </div>
    );
  }

  return (
    <div data-testid="prices-tab">
      <VerificationLine verified={verified} />

      <form
        className="pi-filter-row"
        style={{ marginTop: 14 }}
        data-testid="check-link-form"
        onSubmit={(event) => {
          event.preventDefault();
          const url = checkLink.trim();
          if (url) setCheckTarget({ url });
        }}
      >
        <label className="pi-filter-field pi-filter-field-grow">
          <span className="pi-field-label">Check one product</span>
          <input
            type="text"
            className="pi-control"
            value={checkLink}
            onChange={(event) => setCheckLink(event.target.value)}
            placeholder={`Paste a ${BRAND.domain} product link`}
            data-testid="check-link-input"
          />
        </label>
        <button type="submit" className="pi-ghost-button" disabled={!checkLink.trim()}>
          Check price
        </button>
      </form>
      <CheckPricePanel
        target={checkTarget}
        onClose={() => setCheckTarget(null)}
        onCheckProduct={setCheckTarget}
        onSearch={(target) => {
          setCheckTarget(null);
          setSearchTarget(target);
        }}
        onChanged={onProductChanged}
      />
      <SearchStoresPanel
        target={searchTarget}
        onClose={() => setSearchTarget(null)}
        onChanged={onProductChanged}
      />

      <div style={{ marginTop: 14, display: "grid", gap: 12 }}>
        <div className="pi-chip-row pi-chip-row-tight" role="group" aria-label="Price position filter">
          {POSITION_CHIPS.map((chip) => (
            <button
              key={chip.value || "all"}
              type="button"
              className="pi-chip"
              aria-pressed={position === chip.value}
              onClick={() => update({ position: chip.value })}
              data-testid={`position-chip-${chip.value || "all"}`}
              title={
                chip.value === "no_stock"
                  ? "Accepted matches exist, but none is in stock and current"
                  : chip.value === "no_offer"
                    ? "No accepted competitor offer at all"
                    : undefined
              }
            >
              {chip.label}
              {/* The "All" chip carries an empty value, so its count comes from the
                  `all` key. Reading `chipCounts[""]` was undefined and printed 0
                  beside a table of rows — the exact "numbers must be honest" defect
                  this checkpoint fixes. */}
              <span className="pi-chip-count">
                {formatNumber(chipCounts[chip.value || "all"] ?? 0)}
              </span>
            </button>
          ))}
          <button
            type="button"
            className="pi-chip"
            aria-pressed={Boolean(params.get("suspect"))}
            onClick={() => update({ suspect: params.get("suspect") ? "" : "1" })}
            data-testid="suspect-toggle"
            title="Products with a verified match that may not be the same item"
          >
            Suspect matches only
            <span className="pi-chip-count">{formatNumber(suspectProducts)}</span>
          </button>
        </div>

        <div className="pi-filter-row">
          <label className="pi-filter-field pi-filter-field-grow">
            <span className="pi-field-label">Search</span>
            <SearchInput
              value={params.get("q") || ""}
              onCommit={(next) => update({ q: next })}
              placeholder="Product name or SKU"
              icon={<SearchIcon size={14} />}
            />
          </label>
          <FilterSelect
            label="Brand"
            value={params.get("brand") || ""}
            onChange={(value) => update({ brand: value })}
            options={[
              { value: "", label: "All brands" },
              ...options.brands.map((brand) => ({ value: brand, label: brand })),
            ]}
          />
          <FilterSelect
            label="Store"
            value={params.get("store") || ""}
            onChange={(value) => update({ store: value })}
            options={[
              { value: "", label: "All stores" },
              ...options.stores.map((store) => ({ value: store.id, label: store.domain })),
            ]}
          />
          <FilterSelect
            label="Priority"
            value={params.get("priority") || ""}
            onChange={(value) => update({ priority: value })}
            options={[
              { value: "", label: "All priorities" },
              ...PRIORITY_ORDER.map((value) => ({ value, label: PRIORITY_LABELS[value] })),
            ]}
          />
          <button
            type="button"
            className="pi-ghost-button"
            onClick={() => setMoreOpen((value) => !value)}
            aria-expanded={moreOpen}
            aria-controls="pi-more-filters"
          >
            <FilterIcon size={13} /> More filters
            {moreActive ? <span className="pi-chip-count">{moreActive}</span> : null}
          </button>
          {hasFilters ? (
            <button type="button" className="pi-ghost-button" onClick={clearAll} data-testid="clear-all-filters">
              Clear all
              <span className="pi-chip-count">{activeFilters.length}</span>
            </button>
          ) : null}
        </div>

        {hasFilters ? (
          <div className="pi-active-filters" data-testid="active-filters">
            {activeFilters.map((item) => (
              <span className="pi-active-chip" key={item.key}>
                {item.label}
                <button
                  type="button"
                  onClick={() => removeFilter(item.key)}
                  aria-label={`Remove filter ${item.label}`}
                  title="Remove"
                >
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        ) : null}

        {moreOpen ? (
          <div className="pi-more-filters" id="pi-more-filters" data-testid="more-filters">
            <FilterSelect
              label="Stock"
              value={params.get("stock") || ""}
              onChange={(value) => update({ stock: value })}
              options={[
                { value: "", label: "All stock" },
                ...Object.entries(STOCK_LABELS).map(([value, label]) => ({ value, label })),
              ]}
            />
            <FilterSelect
              label="Record status"
              value={params.get("status") || ""}
              onChange={(value) => update({ status: value })}
              options={[
                { value: "", label: "All statuses" },
                ...Object.entries(RECORD_STATUS).map(([value, label]) => ({ value, label })),
              ]}
            />
            <FilterSelect
              label="Family"
              value={params.get("family") || ""}
              onChange={(value) => update({ family: value })}
              options={[
                { value: "", label: "All families" },
                // A human label, never the internal "brand|tokens" key.
                ...options.families.slice(0, 200).map((family) => ({
                  value: family,
                  label: familyLabel(family),
                })),
              ]}
            />
            <label className="pi-filter-field">
              <span className="pi-field-label">Min gap %</span>
              <span style={{ position: "relative", display: "inline-flex" }}>
                <input
                  type="number"
                  min="0"
                  step="1"
                  inputMode="numeric"
                  value={params.get("minGap") || ""}
                  onChange={(event) => update({ minGap: event.target.value })}
                  className="pi-control pi-num-left"
                  placeholder="e.g. 10"
                  style={{ paddingRight: 26 }}
                />
                <span
                  aria-hidden="true"
                  style={{
                    position: "absolute",
                    right: 10,
                    top: "50%",
                    transform: "translateY(-50%)",
                    color: "var(--text-muted)",
                    fontSize: 12,
                  }}
                >
                  %
                </span>
              </span>
            </label>
          </div>
        ) : null}
      </div>

      {rows.length === 0 ? (
        <div className="pi-card" style={{ marginTop: 16, padding: 26, textAlign: "center" }} data-testid="prices-empty">
          <div style={{ fontSize: 14, fontWeight: 600, color: "#fff" }}>
            {hasFilters ? "No products match these filters" : "No Product Intel data yet"}
          </div>
          <p className="pi-muted" style={{ marginTop: 6 }}>
            {hasFilters
              ? "Clear the filters or widen the gap."
              : "Run the first scan to build the baseline."}
          </p>
          {hasFilters ? (
            <button type="button" className="pi-ghost-button" onClick={clearAll} style={{ marginTop: 12 }}>
              Clear all filters
            </button>
          ) : onScan ? (
            <button
              type="button"
              onClick={onScan}
              style={{ ...PRIMARY_BUTTON_STYLE, marginTop: 14 }}
            >
              <RefreshCw size={14} />
              <span>Scan stores</span>
            </button>
          ) : null}
        </div>
      ) : (
        <>
          <div className="pi-price-table pi-table-wrap" style={{ marginTop: 14 }} data-testid="prices-table">
            <div className="pi-table-scroll">
              <table className="pi-table">
                <thead>
                  <tr>
                    <th style={{ width: 44 }} aria-label="Expand" />
                    <SortHeader label="Product" column="name" sort={sort} dir={dir} onSort={onSort} />
                    <SortHeader label="Our price" column="our_price" sort={sort} dir={dir} onSort={onSort} numeric />
                    <th>Cheapest</th>
                    <SortHeader label="Gap" column="gap_lkr" sort={sort} dir={dir} onSort={onSort} numeric />
                    <SortHeader label="In stock" column="offer_count" sort={sort} dir={dir} onSort={onSort} />
                    <th>Ours</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <PriceRow
                      key={row.id}
                      row={row}
                      open={expanded.has(row.id)}
                      onToggle={() => toggle(row.id)}
                      variantViews={offerCache[row.id]}
                      loading={loadingOffers[row.id]}
                      error={offerErrors[row.id]}
                      onRetry={() => loadOffers(row.id, { force: true })}
                      onCheck={() => setCheckTarget({ productId: row.id, title: row.name })}
                      onSearch={() => setSearchTarget({ productId: row.id, title: row.name })}
                      onReview={reviewMatch}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="pi-price-cards" data-testid="prices-cards">
            {rows.map((row) => (
              <PriceCard
                key={row.id}
                row={row}
                open={expanded.has(row.id)}
                onToggle={() => toggle(row.id)}
                variantViews={offerCache[row.id]}
                loading={loadingOffers[row.id]}
                error={offerErrors[row.id]}
                onRetry={() => loadOffers(row.id, { force: true })}
                onCheck={() => setCheckTarget({ productId: row.id, title: row.name })}
                onSearch={() => setSearchTarget({ productId: row.id, title: row.name })}
                onReview={reviewMatch}
              />
            ))}
          </div>
        </>
      )}

      <div className="pi-table-footer">
        <span className="pi-muted" data-testid="prices-range">
          Showing {local.total === 0 ? 0 : (local.page - 1) * PAGE_SIZE + 1}–
          {Math.min(local.page * PAGE_SIZE, local.total)} of {formatNumber(local.total)}
        </span>
        {local.pages > 1 ? (
          <div className="pi-pagination">
            <button
              type="button"
              className="pi-page-button"
              disabled={local.page <= 1}
              onClick={() => setParams({ page: String(local.page - 1) })}
              aria-label="Previous page"
            >
              Previous
            </button>
            <span className="pi-num-left pi-muted" style={{ fontVariantNumeric: "tabular-nums" }}>
              Page {local.page} of {local.pages}
            </span>
            <button
              type="button"
              className="pi-page-button"
              disabled={local.page >= local.pages}
              onClick={() => setParams({ page: String(local.page + 1) })}
              aria-label="Next page"
            >
              Next
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** One price, shown once: sale with the regular struck through, else just it. */
function OurPrice({ row }) {
  const sale = row.our_sale;
  return (
    <>
      <div style={{ color: "#fff", fontVariantNumeric: "tabular-nums" }}>{formatLkr(sale ?? row.our_price)}</div>
      {sale && row.our_regular ? (
        <div className="pi-small" style={{ textDecoration: "line-through", color: "var(--text-muted)" }}>
          {formatLkr(row.our_regular)}
        </div>
      ) : null}
    </>
  );
}

/** The product cell, shared by the table row and the mobile card. */
function ProductCell({ row }) {
  const primary = row.variants?.[0] || {};
  const size = row.size || primarySize(primary.title || row.name);
  const sku = showSku(row.sku);
  return (
    <div className="pi-product-cell">
      <ProductThumb name={row.name} url={row.image_url} size={40} />
      <div style={{ minWidth: 0 }}>
        <div className="pi-product-name" title={row.name}>
          {row.name}
        </div>
        <div className="pi-product-sub">
          {[row.brand, size ? sizeLabel(size) : null, sku].filter(Boolean).join(" · ")}
        </div>
        <PriorityTag value={row.priority} testId={`priority-${row.id}`} />
        {row.suspect_matches > 0 ? (
          <span className="pi-tag pi-tag-warn" data-testid={`suspect-count-${row.id}`}>
            {row.suspect_matches} suspect {row.suspect_matches === 1 ? "match" : "matches"}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function InStockCell({ row }) {
  if (!row.store_count) return <span className="pi-small">—</span>;
  return (
    <span className="pi-num-left" style={{ fontVariantNumeric: "tabular-nums" }}>
      {row.in_stock_count ?? 0} / {row.store_count} stores
    </span>
  );
}

/**
 * The expanded area. It must ALWAYS end in exactly one of three states:
 *   * the verified offers (data),
 *   * an explicit "no competitor offers" message,
 *   * an error with a retry.
 * A blank area is not a state. Rule 4g.
 */
function ExpandedVariants({ row, variantViews, loading, error, onRetry, onReview, actions }) {
  if (error) {
    return (
      <div className="pi-expanded-top">
        <div role="alert" className="pi-small" style={{ color: "#fca5a5" }}>
          Could not load offers for this product.{" "}
          {onRetry ? (
            <button type="button" className="pi-link-button" onClick={onRetry}>
              Retry
            </button>
          ) : null}
        </div>
        {actions}
      </div>
    );
  }

  if (loading && !variantViews) {
    return (
      <div className="pi-expanded-top">
        <div className="pi-small" data-testid={`offers-loading-${row.id}`} style={{ color: "var(--text-secondary)" }}>
          Loading offers…
        </div>
        {actions}
      </div>
    );
  }

  const views = variantViews || [];
  const offerCount = views.reduce((total, variant) => total + (variant.offers || []).length, 0);
  const rejected = views.reduce((total, variant) => total + Number(variant.candidates_rejected || 0), 0);

  if (offerCount === 0) {
    return (
      <div className="pi-expanded-top">
        <div className="pi-small" data-testid={`offers-empty-${row.id}`}>
          <div style={{ color: "#fff", fontWeight: 600 }}>No competitor offers for this product.</div>
          <div style={{ marginTop: 3 }}>
            {rejected > 0
              ? `${formatNumber(rejected)} candidate ${rejected === 1 ? "listing was" : "listings were"} checked and not verified, so the row shows no verified offer.`
              : "No competitor listing has been matched to it yet."}
          </div>
        </div>
        {actions}
      </div>
    );
  }

  return (
    <>
      {views.map((variant, index) => {
        const offers = variant.offers || [];
        const badge = variantBadge(variant, { variantCount: views.length });
        // D3: the title, size and SKU are NOT repeated. A multi-variant product leads
        // each card with a small badge so they stay distinguishable. The first card's
        // head also carries the product's two actions.
        const head =
          badge || index === 0 ? (
            <div className={`pi-variant-head${badge ? "" : " pi-variant-head-bare"}`}>
              {badge ? (
                <span className="pi-variant-badge" data-testid={`variant-badge-${variant.id}`}>
                  {badge}
                </span>
              ) : null}
              {index === 0 ? actions : null}
            </div>
          ) : null;
        if (offers.length === 0) {
          return (
            <div className="pi-variant-card" key={variant.id}>
              {head}
              <div className="pi-small" style={{ padding: "10px 12px" }}>
                No verified competitor offer for this variant.
              </div>
            </div>
          );
        }
        return (
          <div className="pi-variant-card" key={variant.id}>
            {head}
            <div style={{ overflowX: "auto" }}>
              <table className="pi-offers-table">
                <thead>
                  <tr>
                    <th>Store</th>
                    <th>Their title</th>
                    <th className="pi-num" style={{ textAlign: "right" }}>Price</th>
                    <th style={{ textAlign: "right" }}>Gap vs ours</th>
                    <th>Stock</th>
                    <th>Last seen</th>
                    <th aria-label="Open listing" />
                  </tr>
                </thead>
                <tbody>
                  {offers.map((offer) => (
                    <OfferRow key={offer.id} offer={offer} onReview={onReview} />
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })}
    </>
  );
}

function ProductActions({ row, onCheck, onSearch }) {
  return (
    <div className="pi-product-actions">
      <button type="button" className="pi-chip" onClick={onSearch} title="Search competitor stores for this product" data-testid={`search-stores-${row.id}`}>
        <SearchIcon size={13} /> Search stores
      </button>
      <button type="button" className="pi-chip" onClick={onCheck} title="Check today's price on the matched stores" data-testid={`check-price-${row.id}`}>
        <RefreshCw size={13} /> Check price
      </button>
    </div>
  );
}

/** The interactive children a row click must never swallow. */
const NO_TOGGLE_SELECTOR = "a, button, input, select, label, textarea, [data-no-toggle]";

/**
 * D1: one decision shared by the desktop row and the mobile card.
 *
 * Returns true only when a click on the row should toggle the offers dropdown:
 *   * not on an interactive child (the chevron, a link, a filter control);
 *   * not while the user is selecting text (a drag to copy a price must not toggle).
 */
function shouldToggleFromEvent(event) {
  const target = event.target;
  if (target instanceof Element && target.closest(NO_TOGGLE_SELECTOR)) return false;
  if (typeof window !== "undefined" && window.getSelection) {
    const selection = window.getSelection();
    if (selection && String(selection.toString()).trim().length > 0) return false;
  }
  return true;
}

function PriceRow({ row, open, onToggle, variantViews, loading, error, onRetry, onCheck, onSearch, onReview }) {
  // A row click toggles the offers. The chevron button stays the keyboard-accessible
  // control with aria-expanded, and its own click is excluded by the guard above, so
  // it can never double-toggle.
  const onRowClick = (event) => {
    if (!shouldToggleFromEvent(event)) return;
    onToggle();
  };
  return (
    <>
      <tr className="pi-row" data-testid={`price-row-${row.id}`} onClick={onRowClick}>
        <td style={{ textAlign: "center", paddingRight: 0 }}>
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            aria-label={`${open ? "Collapse" : "Expand"} ${row.name}`}
            className="pi-icon-action"
            style={{ borderColor: "transparent", background: "transparent" }}
          >
            {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          </button>
        </td>
        <td>
          <ProductCell row={row} />
        </td>
        <td className="pi-num"><OurPrice row={row} /></td>
        <td>
          {row.cheapest ? (
            <div style={{ display: "grid", gap: 1 }}>
              <span style={{ color: "#fff", fontWeight: 600 }}>{row.cheapest.store_domain}</span>
              <span className="pi-small" style={{ fontVariantNumeric: "tabular-nums" }}>
                {formatLkr(row.cheapest.price_lkr)}
              </span>
              <SuspectFlags flags={row.cheapest.flags} max={2} />
            </div>
          ) : (
            <span className="pi-small">No verified offer</span>
          )}
        </td>
        <td className="pi-num"><GapPill row={row} /></td>
        <td><InStockCell row={row} /></td>
        <td>
          <span className={`pi-tag ${row.our_stock === "in_stock" ? "pi-tag-ok" : ""}`}>
            <StockWords value={row.our_stock} />
          </span>
        </td>
      </tr>
      {open ? (
        <tr>
          <td colSpan={7} style={{ padding: 0 }}>
            <div className="pi-expanded pi-evidence" data-testid={`offers-panel-${row.id}`}>
              <ExpandedVariants
                actions={<ProductActions row={row} onCheck={onCheck} onSearch={onSearch} />}
                row={row}
                variantViews={variantViews}
                loading={loading}
                error={error}
                onRetry={onRetry}
                onReview={onReview}
              />
            </div>
          </td>
        </tr>
      ) : null}
    </>
  );
}

/** The mobile card: the same facts, stacked, and no horizontal scroll. */
function PriceCard({ row, open, onToggle, variantViews, loading, error, onRetry, onCheck, onSearch, onReview }) {
  // D1: the whole card toggles too, on the same rules as the table row. The
  // "Show offers" button below remains the labelled, keyboard-accessible control.
  const onCardClick = (event) => {
    if (!shouldToggleFromEvent(event)) return;
    onToggle();
  };
  return (
    <div className="pi-card pi-clickable" style={{ padding: 14, minWidth: 0 }} onClick={onCardClick} data-testid={`price-card-${row.id}`}>
      <ProductCell row={row} />
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12, marginTop: 12 }}>
        <div>
          <div className="pi-field-label">Our price</div>
          <OurPrice row={row} />
        </div>
        <div>
          <div className="pi-field-label">Cheapest competitor</div>
          <div style={{ color: "#fff", fontWeight: 600 }}>
            {row.cheapest ? row.cheapest.store_domain : "No verified offer"}
          </div>
          {row.cheapest ? (
            <div className="pi-small" style={{ fontVariantNumeric: "tabular-nums" }}>
              {formatLkr(row.cheapest.price_lkr)}
            </div>
          ) : null}
          <SuspectFlags flags={row.cheapest?.flags} max={2} />
        </div>
        <div>
          <div className="pi-field-label">Gap</div>
          <GapPill row={row} />
        </div>
        <div>
          <div className="pi-field-label">In stock at</div>
          <InStockCell row={row} />
        </div>
        <div>
          <div className="pi-field-label">Our stock</div>
          <span className={`pi-tag ${row.our_stock === "in_stock" ? "pi-tag-ok" : ""}`}>
            <StockWords value={row.our_stock} />
          </span>
        </div>
      </div>
      <button
        type="button"
        className="pi-ghost-button"
        onClick={onToggle}
        aria-expanded={open}
        style={{ marginTop: 12, width: "100%", justifyContent: "center" }}
      >
        {open ? "Hide offers" : "Show offers"}
      </button>
      {open ? (
        <div style={{ marginTop: 12 }} data-testid={`offers-panel-${row.id}`} data-no-toggle>
          <ExpandedVariants
            actions={<ProductActions row={row} onCheck={onCheck} onSearch={onSearch} />}
            row={row}
            variantViews={variantViews}
            loading={loading}
            error={error}
            onRetry={onRetry}
            onReview={onReview}
          />
        </div>
      ) : null}
    </div>
  );
}

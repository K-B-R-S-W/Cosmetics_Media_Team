"use client";

import { useCallback, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Filter as FilterIcon,
  RefreshCw,
} from "lucide-react";

import {
  getPrices,
  getPricesSnapshot,
  getProductOffers,
} from "@/lib/productIntel/api.js";
import {
  EDITION_LABELS,
  RECORD_STATUS,
  STOCK_LABELS,
} from "@/lib/productIntel/constants.js";
import { filterPriceRows, paginate, sortPriceRows } from "@/lib/productIntel/filters.js";
import { fromCompactPayload } from "@/lib/productIntel/priceRows.js";
import {
  formatAge,
  formatGap,
  formatLkr,
  formatUnitPrice,
} from "@/lib/productIntel/format.js";
import { primarySize, sizeLabel } from "@/lib/productIntel/text.js";
import ProductThumb from "./ProductThumb";
import { PRIMARY_BUTTON_STYLE } from "./ProductIntelHeader";
import SearchInput from "./SearchInput";
import useCachedResource from "./useCachedResource";

const PAGE_SIZE = 50;

/** The four position chips, which double as the page summary. */
const POSITION_CHIPS = [
  { value: "", label: "All" },
  { value: "competitor_cheaper", label: "Competitor cheaper" },
  { value: "tie", label: "Within tolerance" },
  { value: "we_cheapest", label: "We're cheapest" },
  { value: "none", label: "No competitor offer" },
];

function FilterSelect({ label, value, onChange, options }) {
  return (
    <label style={{ display: "grid", gap: 4 }}>
      <span className="pi-label">{label}</span>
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
    <th className={numeric ? "pi-num" : undefined} aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"}>
      <button
        type="button"
        className="pi-table-sort"
        data-active={active ? "true" : "false"}
        onClick={() => onSort(column)}
        title={`Sort by ${label}`}
      >
        {label}
        {active ? <span aria-hidden="true">{dir === "asc" ? "↑" : "↓"}</span> : null}
      </button>
    </th>
  );
}

function StockWords({ value }) {
  return <>{STOCK_LABELS[value] || "Unknown"}</>;
}

function OfferRow({ offer }) {
  const value = offer.available
    ? "#6ee7b7"
    : offer.stock_state === "out_of_stock"
      ? "var(--text-muted)"
      : "#fcd34d";
  return (
    <tr style={{ borderTop: "1px solid rgba(255,255,255,0.05)", opacity: offer.available ? 1 : 0.62 }}>
      <td style={{ color: "#fff", fontWeight: 600 }}>{offer.store_domain}</td>
      <td style={{ minWidth: 220 }}>
        <div style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
          <ProductThumb name={offer.title} url={offer.image_url} size={26} />
          <div style={{ minWidth: 0 }}>
            <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 300 }} title={offer.title}>
              {offer.title}
            </div>
            <div className="pi-small" style={{ marginTop: 2 }}>{offer.variant_text || sizeLabel(offer.size) || "—"}</div>
          </div>
        </div>
      </td>
      <td className="pi-num">
        <div style={{ color: value }}>{formatLkr(offer.effective_price_lkr)}</div>
        {offer.sale_price_text && offer.regular_price_text ? (
          <div className="pi-small" style={{ textDecoration: "line-through", color: "var(--text-muted)" }}>
            {formatLkr(offer.regular_price_text)}
          </div>
        ) : null}
      </td>
      <td>
        <span className={`pi-tag ${offer.available ? "pi-tag-ok" : ""}`}>
          <StockWords value={offer.stock_state} />
        </span>
        {offer.stale ? <span className="pi-tag pi-tag-warn" style={{ marginLeft: 5 }}>Stale</span> : null}
      </td>
      <td className="pi-small">{EDITION_LABELS[offer.edition_relation] || "—"}</td>
      <td className="pi-num" style={{ color: offer.difference_lkr < 0 ? "#fca5a5" : offer.difference_lkr > 0 ? "#6ee7b7" : "var(--text-secondary)" }}>
        {offer.difference_lkr === null ? "—" : formatGap(offer.difference_lkr, offer.difference_pct)}
      </td>
      <td className="pi-small" style={{ whiteSpace: "nowrap" }}>{formatAge(offer.observed_at)}</td>
      <td>
        {offer.source_url ? (
          <a
            href={offer.source_url}
            target="_blank"
            rel="noreferrer"
            aria-label={`Open ${offer.store_domain} in a new tab`}
            title={offer.store_domain}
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
      <strong style={{ color: "#fff" }}>{verified.total ?? 0} verified matches across {stores} of {total} stores.</strong>{" "}
      {verified.barcode ?? 0} by barcode, {verified.rule ?? 0} confirmed by rule,{" "}
      {verified.reviewer ?? 0} confirmed by a reviewer. Price is never used to match.
    </div>
  );
}

export default function PriceComparisonTab({ params, setParams, refreshKey, onScan, skeleton }) {
  const [expanded, setExpanded] = useState(new Set());
  const [offerCache, setOfferCache] = useState({});
  const [loadingOffers, setLoadingOffers] = useState({});
  const [offerErrors, setOfferErrors] = useState({});
  const [moreOpen, setMoreOpen] = useState(false);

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

  // Chip counts come from the unfiltered catalogue so a chip always states how
  // many records it would show, even while another filter is active.
  const chipCounts = useMemo(() => {
    const counts = { "": allRows.length, competitor_cheaper: 0, tie: 0, we_cheapest: 0, none: 0 };
    for (const row of allRows) {
      if (!row.offers_available) {
        counts.none += 1;
        continue;
      }
      if (row.positions?.includes("competitor_cheaper")) counts.competitor_cheaper += 1;
      if (row.positions?.includes("tie")) counts.tie += 1;
      if (row.positions?.includes("we_cheapest")) counts.we_cheapest += 1;
    }
    return counts;
  }, [allRows]);

  const local = useMemo(() => {
    if (!allRows.length) return { rows: [], total: 0, page: 1, pageSize: PAGE_SIZE, pages: 1 };
    const filtered = filterPriceRows(allRows, {
      brand: params.get("brand") || "",
      store: params.get("store") || "",
      status: params.get("status") || "",
      position,
      stock: params.get("stock") || "",
      minGap: params.get("minGap") ? Number(params.get("minGap")) : null,
      edition: params.get("edition") || "",
      family: params.get("family") || "",
      q: params.get("q") || "",
    });
    const sorted = sortPriceRows(filtered, sort, dir);
    return paginate(sorted, params.get("page") || 1, PAGE_SIZE);
  }, [allRows, params, position, sort, dir]);

  const rows = local.rows || [];
  const moreFilters = ["stock", "status", "edition", "family", "minGap"];
  const hasFilters =
    moreFilters.some((key) => params.get(key)) ||
    ["q", "brand", "store", "position"].some((key) => params.get(key));
  const moreActive = moreFilters.filter((key) => params.get(key)).length;

  function update(next) {
    setParams({ ...next, page: "1" });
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
      const payload = await getProductOffers(productId);
      const variants = payload?.variants || [];
      // The row already carries its variants, which is the normal path. Only
      // replace them when the detail call actually returned something.
      if (variants.length) {
        setOfferCache((current) => ({ ...current, [productId]: variants }));
      }
    } catch (failure) {
      setOfferErrors((current) => ({ ...current, [productId]: failure.message }));
    } finally {
      setLoadingOffers((current) => ({ ...current, [productId]: false }));
    }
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

      <div style={{ marginTop: 14, display: "grid", gap: 10 }}>
        <div className="pi-chip-row" role="group" aria-label="Price position filter">
          {POSITION_CHIPS.map((chip) => (
            <button
              key={chip.value || "all"}
              type="button"
              className="pi-chip"
              aria-pressed={position === chip.value}
              onClick={() => update({ position: chip.value })}
              data-testid={`position-chip-${chip.value || "all"}`}
            >
              {chip.label}
              <span className="pi-chip-count">{chipCounts[chip.value] ?? 0}</span>
            </button>
          ))}
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
          <label style={{ display: "grid", gap: 4, flex: "1 1 220px", minWidth: 180 }}>
            <span className="pi-label">Search</span>
            <SearchInput
              value={params.get("q") || ""}
              onCommit={(next) => update({ q: next })}
              placeholder="Product name or SKU"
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
          <button
            type="button"
            className="pi-control"
            onClick={() => setMoreOpen((value) => !value)}
            aria-expanded={moreOpen}
            style={{ display: "inline-flex", alignItems: "center", gap: 6, cursor: "pointer" }}
          >
            <FilterIcon size={13} /> More filters
            {moreActive ? <span className="pi-tag">{moreActive}</span> : null}
          </button>
          {hasFilters ? (
            <button
              type="button"
              className="pi-link-button"
              onClick={() =>
                setParams({
                  brand: "",
                  store: "",
                  status: "",
                  position: "",
                  stock: "",
                  edition: "",
                  family: "",
                  minGap: "",
                  q: "",
                  page: "1",
                })
              }
            >
              Clear all
            </button>
          ) : null}
        </div>

        {moreOpen ? (
          <div className="pi-card" style={{ padding: 12, display: "flex", gap: 10, flexWrap: "wrap" }} data-testid="more-filters">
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
              label="Edition"
              value={params.get("edition") || ""}
              onChange={(value) => update({ edition: value })}
              options={[
                { value: "", label: "All editions" },
                ...Object.entries(EDITION_LABELS).map(([value, label]) => ({ value, label })),
              ]}
            />
            <FilterSelect
              label="Family"
              value={params.get("family") || ""}
              onChange={(value) => update({ family: value })}
              options={[
                { value: "", label: "All families" },
                ...options.families.slice(0, 200).map((family) => ({ value: family, label: family })),
              ]}
            />
            <label style={{ display: "grid", gap: 4, width: 110 }}>
              <span className="pi-label">Min gap %</span>
              <input
                type="number"
                min="0"
                step="1"
                value={params.get("minGap") || ""}
                onChange={(event) => update({ minGap: event.target.value })}
                className="pi-control pi-num-left"
              />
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
          {!hasFilters && onScan ? (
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
          <div
            className="pi-price-table pi-card"
            style={{ marginTop: 14, overflowX: "auto" }}
            data-testid="prices-table"
          >
            <table className="pi-table" style={{ minWidth: 900 }}>
              <thead>
                <tr>
                  <th style={{ width: 30 }} aria-label="Expand" />
                  <SortHeader label="Product" column="name" sort={sort} dir={dir} onSort={onSort} />
                  <SortHeader label="Our price" column="our_price" sort={sort} dir={dir} onSort={onSort} numeric />
                  <th>Cheapest competitor</th>
                  <SortHeader label="Gap" column="gap_lkr" sort={sort} dir={dir} onSort={onSort} numeric />
                  <th>In stock at</th>
                  <th>Our stock</th>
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
                  />
                ))}
              </tbody>
            </table>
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
              />
            ))}
          </div>
        </>
      )}

      {local.total > PAGE_SIZE ? (
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, alignItems: "center", marginTop: 12 }} className="pi-muted">
          <button
            type="button"
            className="pi-control"
            disabled={local.page <= 1}
            onClick={() => setParams({ page: String(local.page - 1) })}
            style={{ cursor: local.page <= 1 ? "not-allowed" : "pointer", opacity: local.page <= 1 ? 0.5 : 1 }}
          >
            Previous
          </button>
          <span className="pi-num-left">
            Page {local.page} of {local.pages}
          </span>
          <button
            type="button"
            className="pi-control"
            disabled={local.page >= local.pages}
            onClick={() => setParams({ page: String(local.page + 1) })}
            style={{ cursor: local.page >= local.pages ? "not-allowed" : "pointer", opacity: local.page >= local.pages ? 0.5 : 1 }}
          >
            Next
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** One price, shown once: sale with the regular struck through, else just it. */
function OurPrice({ row }) {
  const sale = row.our_sale;
  return (
    <>
      <div style={{ color: "#fff" }}>{formatLkr(sale ?? row.our_price)}</div>
      {sale && row.our_regular ? (
        <div className="pi-small" style={{ textDecoration: "line-through", color: "var(--text-muted)" }}>
          {formatLkr(row.our_regular)}
        </div>
      ) : null}
    </>
  );
}

function PriceRow({ row, open, onToggle, variantViews, loading, error, onRetry }) {
  const primary = row.variants?.[0] || {};
  // `row.size` is the server-computed size: structured, or parsed from the title
  // and marked. The fallback covers a payload that predates the field.
  const size =
    row.size || primarySize(primary.size_value != null ? primary : primary.title || row.name);
  const matched = row.status === "matched";
  // 1.5: the expansion must ALWAYS end in one of three states — data, an explicit
  // empty message, or an error with a retry. Before this, an expansion whose
  // detail call returned nothing and whose row carried no variants rendered an
  // empty area that never resolved.
  const views = (variantViews && variantViews.length ? variantViews : row.variants) || [];
  const hasAnyOffer = views.some((variant) => (variant.offers || []).length > 0);
  const showLoading = loading && !variantViews && !hasAnyOffer;
  return (
    <>
      <tr data-testid={`price-row-${row.id}`}>
        <td style={{ textAlign: "center" }}>
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            aria-label={`${open ? "Collapse" : "Expand"} ${row.name}`}
            style={{ border: 0, background: "transparent", color: "var(--text-secondary)", cursor: "pointer", padding: 2 }}
          >
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
        </td>
        <td style={{ minWidth: 250 }}>
          <div style={{ display: "flex", gap: 9, alignItems: "flex-start" }}>
            <ProductThumb name={row.name} url={primary.image_url} size={30} />
            <div style={{ minWidth: 0 }}>
              <div style={{ color: "#fff", fontWeight: 600, maxWidth: 320 }}>{row.name}</div>
              <div className="pi-small" style={{ marginTop: 2 }}>
                {row.brand} · {sizeLabel(size)}
                {row.sku ? ` · ${row.sku}` : ""}
              </div>
              {!matched ? (
                <span className="pi-tag" style={{ marginTop: 4 }} title={RECORD_STATUS[row.status] || row.status}>
                  Could not verify
                </span>
              ) : null}
            </div>
          </div>
        </td>
        <td className="pi-num"><OurPrice row={row} /></td>
        <td>
          {row.cheapest ? (
            <div>
              <div style={{ color: "#fff" }}>{row.cheapest.store_domain}</div>
              <div className="pi-num-left pi-small">{formatLkr(row.cheapest.price_lkr)}</div>
            </div>
          ) : (
            <span className="pi-small">No offer</span>
          )}
        </td>
        <td className="pi-num" style={{ color: row.difference_lkr < 0 ? "#fca5a5" : row.difference_lkr > 0 ? "#6ee7b7" : "var(--text-secondary)" }}>
          {row.difference_lkr === null ? "—" : formatGap(row.difference_lkr, row.gap_pct)}
        </td>
        <td className="pi-small">
          {row.store_count ? `${row.in_stock_count ?? 0} of ${row.store_count} stores` : "—"}
        </td>
        <td><StockWords value={row.our_stock} /></td>
      </tr>
      {open ? (
        <tr>
          <td colSpan={7} style={{ padding: 0, background: "rgba(8,10,15,0.55)" }}>
            <div style={{ padding: "12px 14px 16px 34px", display: "grid", gap: 12 }} className="pi-evidence">
              {showLoading ? <div className="pi-muted" data-testid={`offers-loading-${row.id}`}>Loading offers…</div> : null}
              {error ? (
                <div role="alert" className="pi-small" style={{ color: "#fca5a5" }}>
                  Could not load offers for this product.{" "}
                  {onRetry ? (
                    <button type="button" className="pi-link-button" onClick={onRetry}>
                      Retry
                    </button>
                  ) : null}
                </div>
              ) : null}
              {!showLoading && !error && !hasAnyOffer ? (
                <div className="pi-small" data-testid={`offers-empty-${row.id}`}>
                  No competitor offers for this product.
                </div>
              ) : null}
              {views.map((variant) => (
                <div key={variant.id} style={{ border: "1px solid var(--border-subtle)", borderRadius: 10, overflow: "hidden" }}>
                  <div style={{ padding: "8px 10px", background: "rgba(148,163,184,0.06)", display: "flex", gap: 10, flexWrap: "wrap" }} className="pi-small">
                    <strong style={{ color: "#fff" }}>{variant.title}</strong>
                    <span>{sizeLabel(variant.size)}</span>
                    <span>{variant.sku || "no SKU"}</span>
                    <span>Ours {formatLkr(variant.effective_price_lkr)} · unit {formatUnitPrice(variant.unit_price_lkr)}</span>
                  </div>
                  <div style={{ overflowX: "auto" }}>
                    <table className="pi-table">
                      <thead>
                        <tr>
                          <th>Store</th>
                          <th>Their title</th>
                          <th className="pi-num">Price</th>
                          <th>Stock</th>
                          <th>Edition</th>
                          <th className="pi-num">Difference</th>
                          <th>Seen</th>
                          <th aria-label="Link" />
                        </tr>
                      </thead>
                      <tbody>
                        {variant.offers.length === 0 && !showLoading ? (
                          <tr>
                            <td colSpan={8} className="pi-small">No competitor offers for this variant.</td>
                          </tr>
                        ) : null}
                        {variant.offers.map((offer) => (
                          <OfferRow key={offer.id} offer={offer} />
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          </td>
        </tr>
      ) : null}
    </>
  );
}

function PriceCard({ row, open, onToggle, variantViews, loading }) {
  const primary = row.variants?.[0] || {};
  const size =
    row.size || primarySize(primary.size_value != null ? primary : primary.title || row.name);
  // 1.5 on mobile: the same three-state guarantee as the table expansion.
  const cardViews = (variantViews && variantViews.length ? variantViews : row.variants) || [];
  const cardHasOffers = cardViews.some((variant) => (variant.offers || []).length > 0);
  const cardLoading = loading && !variantViews && !cardHasOffers;
  return (
    <div className="pi-card" style={{ padding: 12 }}>
      <div style={{ display: "flex", gap: 9, alignItems: "flex-start" }}>
        <ProductThumb name={row.name} url={primary.image_url} size={32} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ color: "#fff", fontWeight: 600, fontSize: 13 }}>{row.name}</div>
          <div className="pi-small" style={{ marginTop: 2 }}>
            {row.brand} · {sizeLabel(size)}
            {row.sku ? ` · ${row.sku}` : ""}
          </div>
        </div>
        {row.status !== "matched" ? <span className="pi-tag">Could not verify</span> : null}
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 10 }}>
        <div>
          <div className="pi-label">Our price</div>
          <OurPrice row={row} />
        </div>
        <div>
          <div className="pi-label">Cheapest</div>
          <div style={{ color: "#fff" }}>
            {row.cheapest ? `${row.cheapest.store_domain} · ${formatLkr(row.cheapest.price_lkr)}` : "No offer"}
          </div>
        </div>
        <div>
          <div className="pi-label">Gap</div>
          <div style={{ color: row.difference_lkr < 0 ? "#fca5a5" : row.difference_lkr > 0 ? "#6ee7b7" : "var(--text-secondary)" }}>
            {row.difference_lkr === null ? "—" : formatGap(row.difference_lkr, row.gap_pct)}
          </div>
        </div>
        <div>
          <div className="pi-label">In stock at</div>
          <div>{row.store_count ? `${row.in_stock_count ?? 0} of ${row.store_count} stores` : "—"}</div>
        </div>
        <div>
          <div className="pi-label">Our stock</div>
          <div><StockWords value={row.our_stock} /></div>
        </div>
      </div>
      <button type="button" className="pi-link-button" onClick={onToggle} aria-expanded={open} style={{ marginTop: 10 }}>
        {open ? "Hide offers" : "Show offers"}
      </button>
      {open ? (
        <div style={{ display: "grid", gap: 6, marginTop: 8 }}>
          {cardLoading ? <div className="pi-small" data-testid={`offers-loading-${row.id}`}>Loading offers…</div> : null}
          {!cardLoading && !cardHasOffers ? (
            <div className="pi-small" data-testid={`offers-empty-${row.id}`}>
              No competitor offers for this product.
            </div>
          ) : null}
          {cardViews
            .flatMap((variant) => variant.offers)
            .map((offer) => (
              <div key={offer.id} className="pi-card" style={{ padding: "8px 9px", opacity: offer.available ? 1 : 0.6 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                  <span style={{ color: "#fff", fontWeight: 600 }}>{offer.store_domain}</span>
                  <span className="pi-num" style={{ color: offer.available ? "#fff" : "var(--text-muted)" }}>
                    {formatLkr(offer.effective_price_lkr)}
                  </span>
                </div>
                <div className="pi-small" style={{ marginTop: 3, display: "flex", gap: 6, alignItems: "flex-start" }}>
                  <ProductThumb name={offer.title} url={offer.image_url} size={22} />
                  <span>{offer.title}</span>
                </div>
                <div className="pi-small" style={{ marginTop: 3, display: "flex", gap: 8, alignItems: "center" }}>
                  <StockWords value={offer.stock_state} />
                  {offer.source_url ? (
                    <a
                      href={offer.source_url}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`Open ${offer.store_domain} in a new tab`}
                      style={{ color: "var(--accent)", display: "inline-flex" }}
                    >
                      <ExternalLink size={12} />
                    </a>
                  ) : null}
                </div>
              </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

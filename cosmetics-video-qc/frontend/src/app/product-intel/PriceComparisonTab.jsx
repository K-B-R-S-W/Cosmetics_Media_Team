"use client";

import { useCallback, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, ExternalLink } from "lucide-react";

import { getPrices, getPricesSnapshot, getProductOffers } from "@/lib/productIntel/api.js";
import { EDITION_LABELS, POSITION_LABELS, RECORD_STATUS, STOCK_LABELS } from "@/lib/productIntel/constants.js";
import { filterPriceRows, paginate, sortPriceRows } from "@/lib/productIntel/filters.js";
import { fromCompactPayload } from "@/lib/productIntel/priceRows.js";
import { confidenceLabel, formatAge, formatGap, formatLkr, formatUnitPrice, statusTone } from "@/lib/productIntel/format.js";
import { primarySize, sizeLabel } from "@/lib/productIntel/text.js";
import ProductThumb from "./ProductThumb";
import SearchInput from "./SearchInput";
import useCachedResource from "./useCachedResource";

const inputStyle = {
  padding: "7px 9px",
  borderRadius: 8,
  border: "1px solid var(--border-subtle)",
  background: "rgba(15,18,26,0.9)",
  color: "var(--text-primary)",
  fontSize: 12,
};

function Badge({ children, tone }) {
  return (
    <span style={{ ...tone, display: "inline-flex", alignItems: "center", padding: "2px 7px", borderRadius: 999, fontSize: 10, fontWeight: 800, whiteSpace: "nowrap" }}>
      {children}
    </span>
  );
}

function FilterSelect({ label, value, onChange, options }) {
  return (
    <label style={{ display: "grid", gap: 4, fontSize: 10, color: "var(--text-muted)", fontWeight: 800, textTransform: "uppercase" }}>
      {label}
      <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)} style={inputStyle}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
    </label>
  );
}

function OfferRow({ offer }) {
  const tone = statusTone(offer.stock_state);
  const value = offer.available ? "#6ee7b7" : offer.stock_state === "out_of_stock" ? "var(--text-muted)" : "#fcd34d";
  return (
    <tr style={{ borderTop: "1px solid rgba(255,255,255,0.05)", opacity: offer.available ? 1 : 0.58, fontSize: 11 }}>
      <td style={{ padding: "8px 6px", color: "#fff", fontWeight: 700 }}>{offer.store_domain}</td>
      <td style={{ padding: "8px 6px", minWidth: 240 }}>
        <div style={{ color: "#fff", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 340 }}>{offer.title}</div>
        <div style={{ color: "var(--text-muted)", display: "flex", gap: 6, alignItems: "center", marginTop: 2 }}>
          {offer.variant_text || "—"}
          {offer.source_url && (
            <a href={offer.source_url} target="_blank" rel="noreferrer" style={{ color: "#7dd3fc", display: "inline-flex", alignItems: "center", gap: 2 }}>
              source <ExternalLink size={10} />
            </a>
          )}
        </div>
      </td>
      <td style={{ padding: "8px 6px", textAlign: "right" }}>
        <div>{formatLkr(offer.regular_price_text)}</div>
        <div style={{ color: value }}>{offer.sale_price_text ? formatLkr(offer.sale_price_text) : "—"}</div>
        <div style={{ color: "var(--text-muted)", fontSize: 10 }}>{offer.original_price_text} {offer.currency}</div>
      </td>
      <td style={{ padding: "8px 6px" }}>
        <Badge tone={tone}>{STOCK_LABELS[offer.stock_state] || offer.stock_state}</Badge>
        {offer.stale && <span style={{ marginLeft: 5 }}><Badge tone={{ color: "#fcd34d", background: "rgba(245,158,11,0.12)", border: "1px solid rgba(245,158,11,0.35)" }}>Stale</Badge></span>}
      </td>
      <td style={{ padding: "8px 6px" }}>{EDITION_LABELS[offer.edition_relation] || offer.edition_relation || "—"}</td>
      <td style={{ padding: "8px 6px", textAlign: "right" }}>{formatUnitPrice(offer.unit_price_lkr)}</td>
      <td style={{ padding: "8px 6px", textAlign: "right", color: offer.difference_lkr < 0 ? "#fca5a5" : offer.difference_lkr > 0 ? "#6ee7b7" : "var(--text-secondary)" }}>
        {offer.difference_lkr === null ? "—" : formatGap(offer.difference_lkr, offer.difference_pct)}
      </td>
      <td style={{ padding: "8px 6px" }}>{confidenceLabel(offer.confidence)}</td>
      <td style={{ padding: "8px 6px", color: "var(--text-muted)", whiteSpace: "nowrap" }}>{formatAge(offer.observed_at)}</td>
    </tr>
  );
}

export default function PriceComparisonTab({ params, setParams, trustMode, refreshKey, onScan, skeleton }) {
  const [expanded, setExpanded] = useState(new Set());
  const [offerCache, setOfferCache] = useState({});
  const [loadingOffers, setLoadingOffers] = useState({});
  const [offerErrors, setOfferErrors] = useState({});
  const [filtersOpen, setFiltersOpen] = useState(false);

  // One compact payload for the whole catalogue, then filter/sort/page locally.
  // The server paged route stays as the fallback if this read fails.
  const loadCatalogue = useCallback(
    (options = {}) => getPricesSnapshot(trustMode, options),
    [trustMode],
  );
  const catalogue = useCachedResource(
    `prices-catalogue?trust=${trustMode}#${refreshKey}`,
    loadCatalogue,
    { initial: null },
  );
  const fallbackQuery = useMemo(() => {
    const search = new URLSearchParams(params);
    search.set("trust", trustMode);
    return search;
  }, [params, trustMode]);
  const loadFallback = useCallback(
    (options = {}) => getPrices(fallbackQuery, options),
    [fallbackQuery],
  );
  const fallback = useCachedResource(
    `prices?${fallbackQuery.toString()}#${refreshKey}`,
    loadFallback,
    { initial: null, enabled: Boolean(catalogue.error && !catalogue.data) },
  );

  // The snapshot is column-oriented; the fallback is already row objects.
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
  const groupByFamily = params.get("group") === "1";
  const filters = ["brand", "store", "status", "position", "stock", "edition", "family", "minGap", "q"];
  const hasFilters = filters.some((key) => params.get(key));

  // Local pipeline mirrors the server: filter → sort → page.
  const local = useMemo(() => {
    if (!allRows.length) {
      return { rows: [], total: 0, page: 1, pageSize: 50, pages: 1 };
    }
    const filtered = filterPriceRows(allRows, {
      brand: params.get("brand") || "",
      store: params.get("store") || "",
      status: params.get("status") || "",
      position: params.get("position") || "",
      stock: params.get("stock") || "",
      minGap: params.get("minGap") ? Number(params.get("minGap")) : null,
      edition: params.get("edition") || "",
      family: params.get("family") || "",
      q: params.get("q") || "",
    });
    const sorted = sortPriceRows(
      filtered,
      params.get("sort") || "gap_pct",
      params.get("dir") || "asc",
    );
    return paginate(sorted, params.get("page") || 1, params.get("pageSize") || 50);
  }, [allRows, params]);

  const rows = useMemo(() => local.rows || [], [local]);
  const families = useMemo(() => {
    const map = new Map();
    for (const row of rows) {
      if (!map.has(row.family_key)) map.set(row.family_key, []);
      map.get(row.family_key).push(row);
    }
    return map;
  }, [rows]);

  function update(key, value) {
    setParams({ [key]: value, page: "1" });
  }

  function toggle(id) {
    const opening = !expanded.has(id);
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    if (opening) loadOffers(id);
  }

  async function loadOffers(productId) {
    if (offerCache[productId] || loadingOffers[productId]) return;
    setLoadingOffers((current) => ({ ...current, [productId]: true }));
    try {
      const payload = await getProductOffers(productId, trustMode);
      setOfferCache((current) => ({ ...current, [productId]: payload.variants || [] }));
    } catch (failure) {
      setOfferErrors((current) => ({ ...current, [productId]: failure.message }));
    } finally {
      setLoadingOffers((current) => ({ ...current, [productId]: false }));
    }
  }

  if (loading && !data) {
    return skeleton || <div data-testid="prices-loading" style={{ padding: 24, color: "var(--text-secondary)", fontSize: 13 }}>Loading price comparison…</div>;
  }
  if (error && !data) {
    return (
      <div role="alert" style={{ marginTop: 16, padding: 14, borderRadius: 10, border: "1px solid rgba(239,68,68,0.4)", background: "rgba(239,68,68,0.10)", color: "#fca5a5", fontSize: 12 }}>
        {error.message}{" "}
        <button type="button" onClick={reload} style={{ border: 0, background: "transparent", color: "#fff", textDecoration: "underline", cursor: "pointer", fontWeight: 800 }}>Retry</button>
      </div>
    );
  }

  return (
    <div data-testid="prices-tab">
      {trustMode === "expanded" && (
        <div style={{ marginTop: 14, padding: "9px 12px", borderRadius: 9, border: "1px solid rgba(245,158,11,0.35)", background: "rgba(245,158,11,0.09)", color: "#fcd34d", fontSize: 12 }}>
          Includes name-based matches, which are less certain. Matching coverage: {data?.matching_coverage?.count ?? "—"} of {data?.matching_coverage?.denominator ?? "—"} eligible records.
        </div>
      )}

      <button type="button" className="pi-filters-toggle" onClick={() => setFiltersOpen((value) => !value)} aria-expanded={filtersOpen} style={{ ...inputStyle, marginTop: 12, color: "#7dd3fc" }}>
        {filtersOpen ? "Hide filters" : "Filters"}
      </button>
      <div className="pi-filters-panel" data-open={filtersOpen ? "true" : "false"} style={{ marginTop: 14, padding: 12, borderRadius: 12, border: "1px solid var(--border-subtle)", background: "var(--bg-card)", display: "grid", gap: 9 }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
          <FilterSelect label="Brand" value={params.get("brand") || ""} onChange={(value) => update("brand", value)} options={[{ value: "", label: "All brands" }, ...options.brands.map((brand) => ({ value: brand, label: brand }))]} />
          <FilterSelect label="Store" value={params.get("store") || ""} onChange={(value) => update("store", value)} options={[{ value: "", label: "All stores" }, ...options.stores.map((store) => ({ value: store.id, label: store.domain }))]} />
          <FilterSelect label="Record status" value={params.get("status") || ""} onChange={(value) => update("status", value)} options={[{ value: "", label: "All statuses" }, ...Object.entries(RECORD_STATUS).map(([value, label]) => ({ value, label }))]} />
          <FilterSelect label="Position" value={params.get("position") || ""} onChange={(value) => update("position", value)} options={[{ value: "", label: "All positions" }, ...Object.entries(POSITION_LABELS).map(([value, label]) => ({ value, label }))]} />
          <FilterSelect label="Stock" value={params.get("stock") || ""} onChange={(value) => update("stock", value)} options={[{ value: "", label: "All stock" }, ...Object.entries(STOCK_LABELS).map(([value, label]) => ({ value, label }))]} />
          <FilterSelect label="Edition" value={params.get("edition") || ""} onChange={(value) => update("edition", value)} options={[{ value: "", label: "All editions" }, ...Object.entries(EDITION_LABELS).map(([value, label]) => ({ value, label }))]} />
          <FilterSelect label="Family" value={params.get("family") || ""} onChange={(value) => update("family", value)} options={[{ value: "", label: "All families" }, ...options.families.slice(0, 200).map((family) => ({ value: family, label: family }))]} />
          <label style={{ display: "grid", gap: 4, fontSize: 10, color: "var(--text-muted)", fontWeight: 800, textTransform: "uppercase" }}>
            Min gap %
            <input type="number" min="0" step="1" value={params.get("minGap") || ""} onChange={(event) => update("minGap", event.target.value)} style={{ ...inputStyle, width: 82 }} />
          </label>
          <label style={{ display: "grid", gap: 4, fontSize: 10, color: "var(--text-muted)", fontWeight: 800, textTransform: "uppercase", minWidth: 180, flex: 1 }}>
            Search
            <SearchInput value={params.get("q") || ""} onCommit={(next) => update("q", next)} placeholder="Name or SKU" />
          </label>
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <FilterSelect label="Sort" value={params.get("sort") || "gap_pct"} onChange={(value) => update("sort", value)} options={[
              { value: "gap_pct", label: "Gap %" },
              { value: "gap_lkr", label: "Gap LKR" },
              { value: "brand", label: "Brand" },
              { value: "name", label: "Name" },
              { value: "our_price", label: "Our price" },
              { value: "offer_count", label: "Offer count" },
            ]} />
            <FilterSelect label="Direction" value={params.get("dir") || "asc"} onChange={(value) => update("dir", value)} options={[{ value: "asc", label: "Ascending" }, { value: "desc", label: "Descending" }]} />
            <FilterSelect label="Rows" value={params.get("pageSize") || "50"} onChange={(value) => update("pageSize", value)} options={[25, 50, 100].map((value) => ({ value: String(value), label: String(value) }))} />
            <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: "var(--text-secondary)" }}>
              <input type="checkbox" checked={groupByFamily} onChange={(event) => setParams({ group: event.target.checked ? "1" : "", page: "1" })} />
              Group by family
            </label>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 11, color: "var(--text-secondary)" }}>
            <span>{local.total ?? 0} records</span>
            {hasFilters && (
              <button type="button" onClick={() => setParams({ brand: "", store: "", status: "", position: "", stock: "", edition: "", family: "", minGap: "", q: "", page: "1" })} style={{ border: 0, background: "transparent", color: "#7dd3fc", fontWeight: 800, cursor: "pointer", textDecoration: "underline" }}>
                Clear all
              </button>
            )}
          </div>
        </div>
      </div>

      {rows.length === 0 ? (
        <div style={{ marginTop: 16, padding: 26, textAlign: "center", borderRadius: 12, border: "1px solid var(--border-subtle)", background: "var(--bg-card)" }} data-testid="prices-empty">
          <div style={{ fontSize: 14, fontWeight: 800, color: "#fff" }}>{hasFilters ? "No results for these filters" : "No Product Intel data yet"}</div>
          <p style={{ marginTop: 6, fontSize: 12, color: "var(--text-secondary)" }}>
            {hasFilters ? "Clear the filters or widen the gap." : "Run the first scan to build the baseline."}
          </p>
          {!hasFilters && onScan && <button type="button" onClick={onScan} style={{ marginTop: 14, padding: "8px 14px", borderRadius: 8, border: 0, background: "linear-gradient(135deg,#06b6d4,#a855f7)", color: "#fff", fontWeight: 800, cursor: "pointer" }}>Scan</button>}
        </div>
      ) : (
        <>
        <div className="pi-price-table" style={{ marginTop: 14, overflowX: "auto", border: "1px solid var(--border-subtle)", borderRadius: 12 }} data-testid="prices-table">
          <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 1040 }}>
            <thead>
              <tr style={{ fontSize: 10, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 0.5, background: "rgba(15,18,26,0.96)" }}>
                <th style={{ padding: "9px 8px", width: 34 }} />
                <th style={{ padding: "9px 8px", textAlign: "left" }}>Product</th>
                <th style={{ padding: "9px 8px", textAlign: "left" }}>Our SKU</th>
                <th style={{ padding: "9px 8px", textAlign: "right" }}>Our price</th>
                <th style={{ padding: "9px 8px", textAlign: "left" }}>Our stock</th>
                <th style={{ padding: "9px 8px", textAlign: "left" }}>Status</th>
                <th style={{ padding: "9px 8px", textAlign: "right" }}>Offers</th>
                <th style={{ padding: "9px 8px", textAlign: "left" }}>Cheapest available</th>
                <th style={{ padding: "9px 8px", textAlign: "right" }}>Difference</th>
                <th style={{ padding: "9px 8px", textAlign: "right" }}>Unit price</th>
                <th style={{ padding: "9px 8px", textAlign: "left" }}>Confidence</th>
              </tr>
            </thead>
            <tbody>
              {[...(groupByFamily ? families.entries() : rows.map((row) => [row.id, [row]]))].map(([family, familyRows]) => (
                <FamilyGroup key={family} family={family} rows={familyRows} groupByFamily={groupByFamily} expanded={expanded} toggle={toggle} offerCache={offerCache} loadingOffers={loadingOffers} offerErrors={offerErrors} />
              ))}
            </tbody>
          </table>
        </div>
        <div className="pi-price-cards" data-testid="prices-cards">
          {rows.map((row) => (
            <PriceMobileCard key={row.id} row={row} open={expanded.has(row.id)} onToggle={() => toggle(row.id)} variantViews={offerCache[row.id]} loading={loadingOffers[row.id]} />
          ))}
        </div>
        </>
      )}

      {local.pages > 1 && (
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, alignItems: "center", marginTop: 12, fontSize: 12, color: "var(--text-secondary)" }}>
          <button type="button" disabled={local.page <= 1} onClick={() => setParams({ page: String(local.page - 1) })} style={{ ...inputStyle, cursor: local.page <= 1 ? "not-allowed" : "pointer", opacity: local.page <= 1 ? 0.5 : 1 }}>Previous</button>
          <span>Page {local.page} of {local.pages}</span>
          <button type="button" disabled={local.page >= local.pages} onClick={() => setParams({ page: String(local.page + 1) })} style={{ ...inputStyle, cursor: local.page >= local.pages ? "not-allowed" : "pointer", opacity: local.page >= local.pages ? 0.5 : 1 }}>Next</button>
        </div>
      )}
    </div>
  );
}

function PriceMobileCard({ row, open, onToggle, variantViews, loading }) {
  const tone = statusTone(row.status);
  const primary = row.variants?.[0] || {};
  return (
    <div style={{ border: "1px solid var(--border-subtle)", borderRadius: 10, background: "var(--bg-card)", padding: 11 }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "flex-start" }}>
        <div style={{ display: "flex", gap: 8, minWidth: 0 }}>
          <ProductThumb name={row.name} size={32} />
          <div style={{ minWidth: 0 }}>
            <div style={{ color: "#fff", fontWeight: 700, fontSize: 12 }}>{row.name}</div>
            <div style={{ color: "var(--text-muted)", fontSize: 10 }}>{row.brand} · {sizeLabel(primary.size)} · {row.sku || "—"}</div>
          </div>
        </div>
        <Badge tone={tone}>{RECORD_STATUS[row.status] || row.status}</Badge>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginTop: 9, fontSize: 11 }}>
        <div><span style={{ color: "var(--text-muted)" }}>Ours</span><div style={{ color: "#fff" }}>{formatLkr(row.our_price)}</div></div>
        <div><span style={{ color: "var(--text-muted)" }}>Cheapest</span><div style={{ color: "#fff" }}>{row.cheapest ? `${row.cheapest.store_domain} · ${formatLkr(row.cheapest.price_lkr)}` : "—"}</div></div>
        <div><span style={{ color: "var(--text-muted)" }}>Difference</span><div style={{ color: row.difference_lkr < 0 ? "#fca5a5" : row.difference_lkr > 0 ? "#6ee7b7" : "var(--text-secondary)" }}>{row.difference_lkr === null ? "—" : formatGap(row.difference_lkr, row.gap_pct)}</div></div>
        <div><span style={{ color: "var(--text-muted)" }}>Offers</span><div style={{ color: "#fff" }}>{row.offers_available} / {row.offers_total}</div></div>
      </div>
      <button type="button" onClick={onToggle} aria-expanded={open} style={{ ...inputStyle, marginTop: 9, color: "#7dd3fc" }}>
        {open ? "Hide offers" : "Show offers"}
      </button>
      {open && (
        <div style={{ display: "grid", gap: 6, marginTop: 8 }}>
          {loading && !variantViews && (
            <div style={{ fontSize: 10, color: "var(--text-secondary)" }}>Loading offers…</div>
          )}
          {(variantViews || row.variants).flatMap((variant) => variant.offers).map((offer) => (
            <div key={offer.id} style={{ padding: "7px 8px", borderRadius: 8, background: "rgba(15,18,26,0.7)", opacity: offer.available ? 1 : 0.6, fontSize: 10 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 6 }}>
                <span style={{ color: "#fff", fontWeight: 700 }}>{offer.store_domain}</span>
                <span style={{ color: "var(--text-secondary)" }}>{formatLkr(offer.effective_price_lkr)}</span>
              </div>
              <div style={{ color: "var(--text-muted)", marginTop: 2 }}>{offer.title}</div>
              <div style={{ color: "var(--text-muted)", marginTop: 2 }}>{STOCK_LABELS[offer.stock_state] || offer.stock_state} · {EDITION_LABELS[offer.edition_relation] || "—"} · {confidenceLabel(offer.confidence)}</div>
              {offer.source_url && <a href={offer.source_url} target="_blank" rel="noreferrer" style={{ color: "#7dd3fc" }}>source</a>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function FamilyGroup({ family, rows, groupByFamily, expanded, toggle, offerCache, loadingOffers, offerErrors }) {
  return (
    <>
      {groupByFamily && (
        <tr>
          <td colSpan={11} style={{ padding: "9px 10px", background: "rgba(148,163,184,0.07)", borderTop: "1px solid var(--border-subtle)" }}>
            <div style={{ fontSize: 11, fontWeight: 800, color: "#a5f3fc" }}>Family: {family}</div>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap", marginTop: 4, fontSize: 10, color: "var(--text-secondary)" }}>
              {rows.flatMap((row) => row.variants).map((variant) => (
                <span key={variant.id}>{sizeLabel(variant.size)} · ours {formatUnitPrice(variant.unit_price_lkr)}</span>
              ))}
            </div>
            <div style={{ marginTop: 4, fontSize: 10, color: "var(--text-muted)" }}>Unit price comparison, not an exact match.</div>
          </td>
        </tr>
      )}
      {rows.map((row) => {
        const open = expanded.has(row.id);
        const tone = statusTone(row.status);
        return (
          <FragmentRow key={row.id} row={row} open={open} onToggle={() => toggle(row.id)} tone={tone} variantViews={offerCache[row.id]} loading={loadingOffers[row.id]} error={offerErrors[row.id]} />
        );
      })}
    </>
  );
}

function FragmentRow({ row, open, onToggle, tone, variantViews, loading, error }) {
  const primary = row.variants?.[0] || {};
  const size = primary.size || primarySize(primary.size_text || primary.title);
  return (
    <>
      <tr style={{ borderTop: "1px solid var(--border-subtle)", fontSize: 12 }} data-testid={`price-row-${row.id}`}>
        <td style={{ padding: "8px 6px", textAlign: "center" }}>
          <button type="button" onClick={onToggle} aria-expanded={open} aria-label={`${open ? "Collapse" : "Expand"} ${row.name}`} style={{ border: 0, background: "transparent", color: "var(--text-secondary)", cursor: "pointer" }}>
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>
        </td>
        <td style={{ padding: "8px 6px", minWidth: 260 }}>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <ProductThumb name={row.name} size={32} />
            <div style={{ minWidth: 0 }}>
              <div style={{ color: "#fff", fontWeight: 700, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: 300 }}>{row.name}</div>
              <div style={{ color: "var(--text-muted)", fontSize: 10 }}>{row.brand} · {sizeLabel(size)} · <span style={{ color: "#7dd3fc" }}>{row.family_key}</span></div>
            </div>
          </div>
        </td>
        <td style={{ padding: "8px 6px", color: "var(--text-secondary)" }}>{row.sku || "—"}</td>
        <td style={{ padding: "8px 6px", textAlign: "right" }}>
          <div>{formatLkr(row.our_price)}</div>
          <div style={{ color: "var(--text-muted)", fontSize: 10 }}>{row.our_sale ? `sale ${formatLkr(row.our_sale)}` : row.our_regular ? `regular ${formatLkr(row.our_regular)}` : "—"}</div>
        </td>
        <td style={{ padding: "8px 6px" }}>{row.our_stock === "in_stock" ? "In stock" : row.our_stock === "out_of_stock" ? "Out of Stock here" : "Our stock unknown"}</td>
        <td style={{ padding: "8px 6px" }}><Badge tone={tone}>{RECORD_STATUS[row.status] || row.status}</Badge></td>
        <td style={{ padding: "8px 6px", textAlign: "right" }}>{row.offers_available} / {row.offers_total}</td>
        <td style={{ padding: "8px 6px" }}>
          {row.cheapest ? (
            <div>
              <div style={{ color: "#fff" }}>{row.cheapest.store_domain}</div>
              <div style={{ color: "var(--text-secondary)" }}>{formatLkr(row.cheapest.price_lkr)}</div>
            </div>
          ) : <span style={{ color: "var(--text-muted)" }}>—</span>}
        </td>
        <td style={{ padding: "8px 6px", textAlign: "right", color: row.difference_lkr < 0 ? "#fca5a5" : row.difference_lkr > 0 ? "#6ee7b7" : "var(--text-secondary)" }}>
          {row.difference_lkr === null ? "—" : formatGap(row.difference_lkr, row.gap_pct)}
        </td>
        <td style={{ padding: "8px 6px", textAlign: "right", color: "var(--text-secondary)" }}>
          <div>{formatUnitPrice(row.unit_price?.ours)}</div>
          <div style={{ color: "var(--text-muted)" }}>→ {formatUnitPrice(row.unit_price?.competitor)}</div>
        </td>
        <td style={{ padding: "8px 6px" }}>{confidenceLabel(row.confidence)}</td>
      </tr>
      {open && (
        <tr>
          <td colSpan={11} style={{ padding: 0, background: "rgba(8,10,15,0.55)" }}>
            <div style={{ padding: "10px 12px 14px 36px", display: "grid", gap: 12 }}>
              {loading && !variantViews && (
                <div style={{ fontSize: 11, color: "var(--text-secondary)" }}>Loading offers…</div>
              )}
              {error && <div role="alert" style={{ fontSize: 11, color: "#fca5a5" }}>{error}</div>}
              {(variantViews || row.variants).map((variant) => (
                <div key={variant.id} style={{ border: "1px solid var(--border-subtle)", borderRadius: 10, overflow: "hidden" }}>
                  <div style={{ padding: "8px 10px", background: "rgba(148,163,184,0.06)", display: "flex", gap: 10, flexWrap: "wrap", fontSize: 11 }}>
                    <strong style={{ color: "#fff" }}>{variant.title}</strong>
                    <span style={{ color: "var(--text-secondary)" }}>{variant.sku || "—"} · {sizeLabel(variant.size)} · {variant.status}</span>
                    <span style={{ color: "var(--text-muted)" }}>Ours {formatLkr(variant.effective_price_lkr)} · unit {formatUnitPrice(variant.unit_price_lkr)}</span>
                  </div>
                  <div style={{ overflowX: "auto" }}>
                    <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 980 }}>
                      <thead>
                        <tr style={{ fontSize: 9, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 0.5 }}>
                          <th style={{ padding: "7px 6px", textAlign: "left" }}>Store</th>
                          <th style={{ padding: "7px 6px", textAlign: "left" }}>Offer</th>
                          <th style={{ padding: "7px 6px", textAlign: "right" }}>Price</th>
                          <th style={{ padding: "7px 6px", textAlign: "left" }}>Stock</th>
                          <th style={{ padding: "7px 6px", textAlign: "left" }}>Edition</th>
                          <th style={{ padding: "7px 6px", textAlign: "right" }}>Unit price</th>
                          <th style={{ padding: "7px 6px", textAlign: "right" }}>Difference</th>
                          <th style={{ padding: "7px 6px", textAlign: "left" }}>Confidence</th>
                          <th style={{ padding: "7px 6px", textAlign: "left" }}>Observed</th>
                        </tr>
                      </thead>
                      <tbody>
                        {variant.offers.length === 0 && !loading && (
                          <tr><td colSpan={9} style={{ padding: 12, color: "var(--text-muted)", fontSize: 11 }}>No competitor offers for this variant.</td></tr>
                        )}
                        {variant.offers.map((offer) => <OfferRow key={offer.id} offer={offer} />)}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

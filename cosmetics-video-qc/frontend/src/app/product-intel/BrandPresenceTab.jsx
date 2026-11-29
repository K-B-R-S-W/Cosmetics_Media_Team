"use client";

import { useCallback, useMemo, useState } from "react";
import { X } from "lucide-react";

import { getBrands } from "@/lib/productIntel/api.js";
import { formatAge, formatLkr, plural } from "@/lib/productIntel/format.js";
import { stockLabel } from "@/lib/productIntel/format.js";
import SearchInput from "./SearchInput";
import useCachedResource from "./useCachedResource";

/** Total offers stored for a brand in one store, and how many are buyable. */
function cellText(cell) {
  if (!cell) return "–";
  if (cell.state === "products_found") return `${cell.available_count ?? 0} / ${cell.count ?? 0}`;
  if (cell.state === "brand_page_only") return "Brand page only";
  if (cell.state === "not_detected") return "–";
  return "–";
}

function cellTitle(cell, store) {
  if (!cell) return `${store.domain}: no scan yet`;
  if (cell.state === "products_found") {
    return `${store.domain}: ${cell.available_count} in stock of ${cell.count} products`;
  }
  if (cell.state === "brand_page_only") {
    return `${store.domain}: the brand has a page but no product listings in the last complete scan`;
  }
  if (cell.state === "not_detected") {
    return `${store.domain}: not found in the last complete scan`;
  }
  return `${store.domain}: no complete scan, so presence is unknown`;
}

export default function BrandPresenceTab({ params, setParams, refreshKey, skeleton }) {
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [showAll, setShowAll] = useState(params.get("all") === "1");

  const loadBrands = useCallback((options = {}) => getBrands(params, options), [params]);
  const { data, loading, error, reload } = useCachedResource(
    `brands?${params.toString()}#${refreshKey}`,
    loadBrands,
    { initial: null },
  );

  async function openBrand(brandKey) {
    setDetailLoading(true);
    setDetail({ brand_key: brandKey, label: brandKey, stores: [] });
    try {
      const result = await getBrands({ brand: brandKey });
      const payload = result?.data ?? result;
      const known = (data?.rows || []).find((row) => row.brand_key === brandKey);
      setDetail({ ...payload, label: known?.label || payload.label || brandKey });
    } catch (failure) {
      setDetail({ brand_key: brandKey, label: brandKey, stores: [], error: failure.message });
    } finally {
      setDetailLoading(false);
    }
  }

  function update(next) {
    setParams({ ...next, page: "1" });
  }

  const stores = data?.filter_options?.stores || [];

  // Default view: the priority list plus every brand we carry. Everything else
  // is behind "Show all brands". Brands with the widest reach come first,
  // because the matrix answers "where are we missing this brand".
  const priorityKeys = useMemo(
    () => new Set(data?.priority_brands || []),
    [data],
  );
  const sorted = useMemo(() => {
    const rows = data?.rows || [];
    const visible = showAll
      ? rows
      : rows.filter((row) => row.carried || priorityKeys.has(row.brand_key));
    return [...visible].sort(
      (left, right) =>
        right.stores_carrying - left.stores_carrying ||
        right.total_products - left.total_products ||
        String(left.label).localeCompare(String(right.label)),
    );
  }, [data, priorityKeys, showAll]);

  if (loading && !data) {
    return skeleton || <div className="pi-muted" style={{ padding: 24 }}>Loading brands…</div>;
  }
  if (error && !data) {
    return (
      <div role="alert" className="pi-notice pi-notice-error" style={{ marginTop: 16 }}>
        {error.message} <button type="button" className="pi-link-button" onClick={reload}>Retry</button>
      </div>
    );
  }

  const priorityCount = (data?.rows || []).filter((row) => priorityKeys.has(row.brand_key)).length;
  const carriedCount = (data?.rows || []).filter((row) => row.carried).length;
  const hiddenCount = (data?.rows || []).filter(
    (row) => !row.carried && !priorityKeys.has(row.brand_key),
  ).length;

  return (
    <div data-testid="brands-tab">
      <p className="pi-muted" style={{ marginTop: 2 }}>
        Each cell reads <strong style={{ color: "#fff" }}>in stock / total products</strong> for that
        brand in that store, from the last complete scan. Our store is first and highlighted. A dash
        means the store does not list the brand, or has not been scanned yet — hover a cell to see
        which.
      </p>

      {/* CHECKPOINT 14 D14.3: one quiet line, not a table row. Four own products
          carry a topic word as their brand and the store name as their vendor, so
          the matrix used to print "Cosmetics.lk" as a brand with 0 offers and 0
          stores. Those rows are dropped at read time (the products stay in the
          catalogue, untouched) and counted here instead. */}
      {data?.store_brand_exclusions?.products > 0 ? (
        <p className="pi-small" style={{ marginTop: 6 }} data-testid="brands-exclusion-note">
          {data.store_brand_exclusions.products} product
          {data.store_brand_exclusions.products === 1 ? "" : "s"} have no brand (the store name is
          used as the vendor).
        </p>
      ) : null}

      <div style={{ marginTop: 12, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
        <label style={{ display: "grid", gap: 4, flex: "1 1 200px", minWidth: 160 }}>
          <span className="pi-label">Search brands</span>
          <SearchInput
            value={params.get("q") || ""}
            onCommit={(next) => update({ q: next })}
            placeholder="Brand name"
          />
        </label>
        <label style={{ display: "grid", gap: 4 }}>
          <span className="pi-label">Brands we carry</span>
          <select
            value={params.get("carried") || "all"}
            onChange={(event) => update({ carried: event.target.value })}
            className="pi-control"
            aria-label="Brands we carry"
          >
            <option value="all">All brands</option>
            <option value="yes">Brands we carry</option>
            <option value="no">Brands we don&rsquo;t carry</option>
          </select>
        </label>
        <label style={{ display: "grid", gap: 4 }}>
          <span className="pi-label">Store</span>
          <select
            value={params.get("store") || ""}
            onChange={(event) => update({ store: event.target.value })}
            className="pi-control"
            aria-label="Store"
          >
            <option value="">All stores</option>
            {stores.map((store) => (
              <option key={store.id} value={store.id}>
                {store.domain}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="pi-segment"
          aria-pressed={showAll}
          onClick={() => {
            setShowAll(!showAll);
            update({ all: showAll ? "" : "1" });
          }}
          data-testid="brands-show-all"
        >
          {showAll
            ? `Showing all ${(data?.rows || []).length} brands`
            : `Show all brands (${hiddenCount} more)`}
        </button>
      </div>

      <div className="pi-chip-row" style={{ marginTop: 10, gap: 14 }} aria-label="Legend">
        <span className="pi-small">
          <strong style={{ color: "#fff" }}>in stock / total</strong> products listed in that store
        </span>
        <span className="pi-small">– not listed or not scanned</span>
        <span className="pi-tag pi-tag-warn">Partial</span>
        <span className="pi-small">last scan incomplete, so a dash is not proof</span>
        <span className="pi-small">
          {priorityCount} priority {priorityCount === 1 ? "brand" : "brands"},{" "}
          {carriedCount} we carry
        </span>
      </div>

      {sorted.length === 0 ? (
        <div className="pi-card" style={{ marginTop: 16, padding: 24, textAlign: "center" }}>
          <div style={{ color: "#fff", fontWeight: 600, fontSize: 13 }}>No brands match these filters</div>
          <p className="pi-muted" style={{ marginTop: 6 }}>
            Clear the search, or choose all brands.
          </p>
        </div>
      ) : (
        <>
          <div className="pi-brands-matrix pi-card" style={{ marginTop: 14, overflowX: "auto" }} data-testid="brands-matrix">
            <table className="pi-table" style={{ minWidth: 900 }}>
              <thead>
                <tr>
                  <th style={{ position: "sticky", left: 0, zIndex: 1, background: "#0b0e14", minWidth: 190 }}>
                    Brand
                  </th>
                  {stores.map((store) => (
                    <th key={store.id} style={{ whiteSpace: "nowrap", textAlign: "center" }}>
                      <span style={store.is_own ? { color: "#fff", fontWeight: 700 } : undefined}>
                        {store.domain}
                      </span>
                      {store.is_own ? <div className="pi-small">our store</div> : null}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sorted.map((row) => (
                  <tr key={row.brand_key} data-testid={`brand-row-${row.brand_key}`}>
                    <td style={{ position: "sticky", left: 0, zIndex: 1, background: "#0b0e14" }}>
                      <button
                        type="button"
                        onClick={() => openBrand(row.brand_key)}
                        style={{ border: 0, background: "transparent", color: "#fff", textAlign: "left", cursor: "pointer", padding: 0 }}
                      >
                        <span style={{ display: "block", fontWeight: 600 }}>{row.label}</span>
                        <span className="pi-small" style={{ display: "block", marginTop: 2 }}>
                          {row.carried ? "we carry it" : "we don't carry it"} · {plural(row.total_products, "offer")} ·{" "}
                          {plural(row.stores_carrying, "store")}
                        </span>
                      </button>
                    </td>
                    {stores.map((store) => {
                      const cell = row.cells?.[store.id];
                      const found = cell?.state === "products_found";
                      return (
                        <td
                          key={store.id}
                          title={cellTitle(cell, store)}
                          className="pi-num-left"
                          style={{
                            textAlign: "center",
                            background: store.is_own ? "rgba(244,63,94,0.06)" : undefined,
                            color: found ? "#fff" : "var(--text-muted)",
                          }}
                        >
                          {cellText(cell)}
                          {store.is_own && found ? <span className="pi-tag pi-tag-ok" style={{ marginLeft: 4 }}>us</span> : null}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="pi-brand-cards" data-testid="brands-cards">
            {sorted.map((row) => (
              <div key={row.brand_key} className="pi-card" style={{ padding: 12 }}>
                <button
                  type="button"
                  onClick={() => openBrand(row.brand_key)}
                  style={{ display: "block", width: "100%", textAlign: "left", border: 0, background: "transparent", color: "#fff", padding: 0, cursor: "pointer" }}
                >
                  <span style={{ display: "block", fontWeight: 600, fontSize: 13 }}>{row.label}</span>
                  <span className="pi-small" style={{ display: "block", marginTop: 2 }}>
                    {row.carried ? "we carry it" : "we don't carry it"} · {plural(row.total_products, "offer")}
                  </span>
                </button>
                <div style={{ marginTop: 8, display: "grid", gap: 4 }}>
                  {stores.map((store) => {
                    const cell = row.cells?.[store.id];
                    return (
                      <div key={store.id} style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                        <span className="pi-small" style={{ color: store.is_own ? "#fff" : "var(--text-secondary)" }}>
                          {store.domain}
                          {store.is_own ? " (us)" : ""}
                        </span>
                        <span className="pi-num-left" style={{ color: cell?.state === "products_found" ? "#fff" : "var(--text-muted)", fontSize: 12 }}>
                          {cellText(cell)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {data && data.pages > 1 ? (
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, alignItems: "center", marginTop: 12 }} className="pi-muted">
          <button type="button" className="pi-control" disabled={data.page <= 1} onClick={() => setParams({ page: String(data.page - 1) })}>
            Previous
          </button>
          <span className="pi-num-left">Page {data.page} of {data.pages}</span>
          <button type="button" className="pi-control" disabled={data.page >= data.pages} onClick={() => setParams({ page: String(data.page + 1) })}>
            Next
          </button>
        </div>
      ) : null}

      {detail ? (
        <div className="pi-card" style={{ marginTop: 16, padding: 16 }} data-testid="brand-detail">
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
            <div>
              <h2 style={{ fontSize: 15, fontWeight: 600, color: "#fff" }}>{detail.label || detail.brand_key}</h2>
              <p className="pi-small" style={{ marginTop: 3 }}>
                Stores ranked by how many products they list, with stock split.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setDetail(null)}
              aria-label="Close brand detail"
              className="pi-icon-button"
              style={{ width: 26, height: 26, borderRadius: 7, border: "1px solid var(--border-subtle)", background: "transparent", color: "var(--text-secondary)", cursor: "pointer" }}
            >
              <X size={13} />
            </button>
          </div>
          {detailLoading ? <div className="pi-muted" style={{ marginTop: 12 }}>Loading…</div> : null}
          {detail.error ? <div style={{ marginTop: 12, fontSize: 12, color: "#fca5a5" }}>{detail.error}</div> : null}
          <div style={{ display: "grid", gap: 12, marginTop: 12 }}>
            {(detail.stores || []).map((store, index) => {
              const inStock = store.products.filter((product) => product.stock_state === "in_stock").length;
              return (
                <div key={store.store_id}>
                  <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
                    <span style={{ fontWeight: 600, color: store.is_own ? "#fff" : "var(--accent)" }}>
                      #{index + 1} {store.store_domain}
                      {store.is_own ? " (us)" : ""}
                    </span>
                    <span className="pi-small">
                      {store.products.length} products · {inStock} in stock · {store.products.length - inStock} out of stock
                    </span>
                    {store.marker ? <span className="pi-tag pi-tag-warn">{store.marker}</span> : null}
                  </div>
                  <div style={{ display: "grid", gap: 5, marginTop: 5 }}>
                    {store.products.map((product) => (
                      <div key={product.id} className="pi-card" style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "6px 8px" }}>
                        <span style={{ minWidth: 0 }}>
                          <span style={{ color: "#fff" }}>{product.title}</span>
                          <span className="pi-small"> {product.variant_text || ""}</span>
                        </span>
                        <span className="pi-small" style={{ whiteSpace: "nowrap" }}>
                          {formatLkr(product.effective_price_lkr)} · {stockLabel(product.stock_state)} · {formatAge(product.observed_at)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
            {!detailLoading && (detail.stores || []).length === 0 && !detail.error ? (
              <div className="pi-muted">No products found for this brand in the current data.</div>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

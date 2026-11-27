"use client";

import { useCallback, useState } from "react";
import { X } from "lucide-react";

import { getBrands } from "@/lib/productIntel/api.js";
import { formatAge, formatLkr } from "@/lib/productIntel/format.js";
import ScrollHint from "./ScrollHint";
import SearchInput from "./SearchInput";
import useCachedResource from "./useCachedResource";

const STATE_LABELS = {
  products_found: "Products Found",
  brand_page_only: "Brand Page/Menu Only",
  not_detected: "Not Detected After Complete Scan",
  could_not_verify: "Could Not Verify",
};

const STATE_TONES = {
  products_found: { background: "rgba(16,185,129,0.14)", color: "#6ee7b7", border: "1px solid rgba(16,185,129,0.35)" },
  brand_page_only: { background: "rgba(56,189,248,0.12)", color: "#7dd3fc", border: "1px solid rgba(56,189,248,0.3)" },
  not_detected: { background: "rgba(148,163,184,0.10)", color: "#cbd5e1", border: "1px solid rgba(148,163,184,0.25)" },
  could_not_verify: { background: "rgba(245,158,11,0.12)", color: "#fcd34d", border: "1px solid rgba(245,158,11,0.35)" },
};

const inputStyle = {
  padding: "7px 9px",
  borderRadius: 8,
  border: "1px solid var(--border-subtle)",
  background: "rgba(15,18,26,0.9)",
  color: "var(--text-primary)",
  fontSize: 12,
};

export default function BrandPresenceTab({ params, setParams, refreshKey, skeleton }) {
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const loadBrands = useCallback(
    (options = {}) => getBrands(params, options),
    [params],
  );
  const { data, loading, error, reload } = useCachedResource(
    `brands?${params.toString()}#${refreshKey}`,
    loadBrands,
    { initial: null },
  );

  async function openBrand(brandKey) {
    setDetailLoading(true);
    setDetail({ brand_key: brandKey, stores: [] });
    try {
      const result = await getBrands({ brand: brandKey });
      setDetail(result?.data ?? result);
    } catch (failure) {
      setDetail({ brand_key: brandKey, stores: [], error: failure.message });
    } finally {
      setDetailLoading(false);
    }
  }

  function update(key, value) {
    setParams({ [key]: value, page: "1" });
  }

  if (loading && !data) {
    return skeleton || <div style={{ padding: 24, color: "var(--text-secondary)", fontSize: 13 }}>Loading brands…</div>;
  }
  if (error && !data) {
    return (
      <div role="alert" style={{ marginTop: 16, padding: 14, borderRadius: 10, border: "1px solid rgba(239,68,68,0.4)", background: "rgba(239,68,68,0.10)", color: "#fca5a5", fontSize: 12 }}>
        {error.message}{" "}
        <button type="button" onClick={reload} style={{ border: 0, background: "transparent", color: "#fff", textDecoration: "underline", cursor: "pointer", fontWeight: 800 }}>Retry</button>
      </div>
    );
  }

  const stores = data?.filter_options?.stores || [];
  const rows = data?.rows || [];
  return (
    <div data-testid="brands-tab">
      <div style={{ marginTop: 14, padding: 12, borderRadius: 12, border: "1px solid var(--border-subtle)", background: "var(--bg-card)", display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
        <label style={{ display: "grid", gap: 4, fontSize: 10, color: "var(--text-muted)", fontWeight: 800, textTransform: "uppercase", minWidth: 220, flex: 1 }}>
          Search brands
          <SearchInput value={params.get("q") || ""} onCommit={(next) => update("q", next)} placeholder="Brand name" />
        </label>
        <label style={{ display: "grid", gap: 4, fontSize: 10, color: "var(--text-muted)", fontWeight: 800, textTransform: "uppercase" }}>
          Brands we carry
          <select value={params.get("carried") || "all"} onChange={(event) => update("carried", event.target.value)} style={inputStyle}>
            <option value="all">All brands</option>
            <option value="yes">Brands we carry</option>
            <option value="no">Brands we don’t carry</option>
          </select>
        </label>
        <label style={{ display: "grid", gap: 4, fontSize: 10, color: "var(--text-muted)", fontWeight: 800, textTransform: "uppercase" }}>
          Store
          <select value={params.get("store") || ""} onChange={(event) => update("store", event.target.value)} style={inputStyle}>
            <option value="">All stores</option>
            {stores.map((store) => <option key={store.id} value={store.id}>{store.domain}</option>)}
          </select>
        </label>
        <label style={{ display: "grid", gap: 4, fontSize: 10, color: "var(--text-muted)", fontWeight: 800, textTransform: "uppercase" }}>
          State
          <select value={params.get("state") || ""} onChange={(event) => update("state", event.target.value)} style={inputStyle}>
            <option value="">All states</option>
            {Object.entries(STATE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <span style={{ fontSize: 11, color: "var(--text-secondary)" }}>{data?.total ?? 0} brands</span>
      </div>

      {rows.length === 0 ? (
        <div style={{ marginTop: 16, padding: 24, textAlign: "center", borderRadius: 12, border: "1px solid var(--border-subtle)", background: "var(--bg-card)", color: "var(--text-secondary)", fontSize: 12 }}>
          No brands for these filters.
        </div>
      ) : (
        <>
        <div className="pi-brands-matrix" style={{ marginTop: 14, overflowX: "auto", border: "1px solid var(--border-subtle)", borderRadius: 12 }} data-testid="brands-matrix">
          <table style={{ borderCollapse: "collapse", minWidth: 1100, width: "100%" }}>
            <thead>
              <tr style={{ fontSize: 9, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 0.4, background: "rgba(15,18,26,0.96)" }}>
                <th style={{ position: "sticky", left: 0, zIndex: 1, background: "rgba(15,18,26,0.98)", padding: "9px 10px", textAlign: "left", minWidth: 190 }}>Brand</th>
                {stores.map((store) => <th key={store.id} style={{ padding: "9px 7px", textAlign: "left", whiteSpace: "nowrap" }}>{store.domain}</th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.brand_key} style={{ borderTop: "1px solid var(--border-subtle)", fontSize: 10 }}>
                  <td style={{ position: "sticky", left: 0, zIndex: 1, background: "rgba(15,18,26,0.98)", padding: "8px 10px" }}>
                    <button type="button" onClick={() => openBrand(row.brand_key)} style={{ border: 0, background: "transparent", color: "#fff", textAlign: "left", cursor: "pointer", padding: 0 }}>
                      <span style={{ display: "block", fontWeight: 800 }}>{row.label}</span>
                      <span style={{ display: "block", color: "var(--text-muted)", fontSize: 9 }}>{row.carried ? "we carry" : "we don’t carry"} · {row.total_products} products</span>
                    </button>
                  </td>
                  {stores.map((store) => {
                    const cell = row.cells?.[store.id] || { state: "could_not_verify" };
                    return (
                      <td key={store.id} style={{ padding: "6px 5px" }}>
                        <span
                          title={`${STATE_LABELS[cell.state] || cell.state}${cell.count ? ` · ${cell.count} products` : ""}`}
                          style={{ ...STATE_TONES[cell.state], display: "inline-block", padding: "3px 6px", borderRadius: 7, fontSize: 9, fontWeight: 700, whiteSpace: "nowrap" }}
                        >
                          {STATE_LABELS[cell.state] || cell.state}
                          {cell.state === "products_found" ? ` (${cell.available_count}/${cell.count})` : ""}
                        </span>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="pi-brand-cards" data-testid="brands-cards">
          {rows.map((row) => {
            const populated = stores
              .map((store) => ({ store, cell: row.cells?.[store.id] }))
              .filter((item) => item.cell && item.cell.state === "products_found");
            return (
              <div key={row.brand_key} style={{ border: "1px solid var(--border-subtle)", borderRadius: 10, background: "var(--bg-card)", padding: 11 }}>
                <button
                  type="button"
                  onClick={() => openBrand(row.brand_key)}
                  style={{ display: "block", width: "100%", textAlign: "left", border: 0, background: "transparent", color: "#fff", padding: 0, cursor: "pointer" }}
                >
                  <span style={{ display: "block", fontWeight: 800, fontSize: 12 }}>{row.label}</span>
                  <span style={{ display: "block", color: "var(--text-muted)", fontSize: 10, marginTop: 2 }}>
                    {row.carried ? "we carry" : "we don’t carry"} · {row.total_products} products · {row.total_available} in stock
                  </span>
                </button>
                <div style={{ marginTop: 7, display: "grid", gap: 4 }}>
                  {populated.length === 0 && (
                    <div style={{ fontSize: 10, color: "var(--text-muted)" }}>No store lists this brand.</div>
                  )}
                  {populated.map(({ store, cell }) => (
                    <div key={store.id} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 10 }}>
                      <span style={{ color: "var(--text-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{store.domain}</span>
                      <span style={{ color: "#fff", whiteSpace: "nowrap" }}>
                        {cell.available_count} in stock / {cell.count} products
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
        <div className="pi-brands-hint">
          <ScrollHint label="Scroll sideways for the other stores" />
        </div>
        </>
      )}

      {data && data.pages > 1 && (
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, alignItems: "center", marginTop: 12, fontSize: 12, color: "var(--text-secondary)" }}>
          <button type="button" disabled={data.page <= 1} onClick={() => setParams({ page: String(data.page - 1) })} style={inputStyle}>Previous</button>
          <span>Page {data.page} of {data.pages}</span>
          <button type="button" disabled={data.page >= data.pages} onClick={() => setParams({ page: String(data.page + 1) })} style={inputStyle}>Next</button>
        </div>
      )}

      {detail && (
        <div style={{ marginTop: 16, padding: 16, borderRadius: 14, border: "1px solid rgba(56,189,248,0.3)", background: "rgba(56,189,248,0.05)" }} data-testid="brand-detail">
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
            <div>
              <h2 style={{ fontSize: 15, fontWeight: 800, color: "#fff" }}>{detail.brand_key}</h2>
              <p style={{ fontSize: 11, color: "var(--text-secondary)", marginTop: 3 }}>Products, prices and stock per competitor.</p>
            </div>
            <button type="button" onClick={() => setDetail(null)} aria-label="Close brand detail" style={{ width: 28, height: 28, borderRadius: 7, border: "1px solid var(--border-subtle)", background: "transparent", color: "var(--text-secondary)", cursor: "pointer" }}>
              <X size={13} />
            </button>
          </div>
          {detailLoading && <div style={{ marginTop: 12, fontSize: 12, color: "var(--text-secondary)" }}>Loading…</div>}
          {detail.error && <div style={{ marginTop: 12, fontSize: 12, color: "#fca5a5" }}>{detail.error}</div>}
          <div style={{ display: "grid", gap: 12, marginTop: 12 }}>
            {(detail.stores || []).map((store) => (
              <div key={store.store_id}>
                <div style={{ fontSize: 11, fontWeight: 800, color: "#7dd3fc" }}>{store.store_domain}</div>
                <div style={{ display: "grid", gap: 5, marginTop: 5 }}>
                  {store.products.map((product) => (
                    <div key={product.id} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 11, padding: "5px 7px", borderRadius: 7, background: "rgba(15,18,26,0.6)" }}>
                      <span style={{ minWidth: 0 }}>
                        <span style={{ color: "#fff" }}>{product.title}</span>
                        <span style={{ color: "var(--text-muted)" }}> {product.variant_text || ""}</span>
                        {product.source_url && <a href={product.source_url} target="_blank" rel="noreferrer" style={{ color: "#7dd3fc", marginLeft: 6 }}>link</a>}
                      </span>
                      <span style={{ whiteSpace: "nowrap", color: "var(--text-secondary)" }}>
                        {formatLkr(product.effective_price_lkr)} · {product.stock_state} · {formatAge(product.observed_at)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {!detailLoading && (detail.stores || []).length === 0 && !detail.error && (
              <div style={{ fontSize: 12, color: "var(--text-muted)" }}>No products found for this brand in the current data.</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

"use client";

import { useEffect, useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

import { getStores } from "@/lib/productIntel/api.js";
import {
  BARCODE_SOURCE_LABELS,
  BRAND_SOURCE_LABELS,
  MODE_LABELS,
  PLATFORM_LABELS,
  SCOPE_LABELS,
  STOCK_SOURCE_LABELS,
  STORE_ROUTE_LABELS,
  STORE_STATUS,
} from "@/lib/productIntel/constants.js";
import { formatDateTime, formatDuration, formatNumber, formatPct, statusTone } from "@/lib/productIntel/format.js";
import { summariseScan } from "@/lib/productIntel/scanPlan.js";
import StoreChip from "./StoreChip";

const inputStyle = {
  padding: "6px 9px",
  borderRadius: 7,
  border: "1px solid var(--border-subtle)",
  background: "transparent",
  color: "var(--text-secondary)",
  fontSize: 11,
  fontWeight: 800,
  cursor: "pointer",
};

function StatusPill({ status, scope }) {
  const tone = statusTone(status);
  return (
    <span style={{ ...tone, display: "inline-flex", flexDirection: "column", gap: 1, padding: "3px 7px", borderRadius: 8, fontSize: 10, fontWeight: 800 }}>
      <span>{STORE_STATUS[status] || status || "Not checked"}</span>
      {scope && <span style={{ fontWeight: 600, opacity: 0.8 }}>{SCOPE_LABELS[scope] || scope}</span>}
    </span>
  );
}

export default function StoresScansTab({ refreshKey, onScanStores }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [detailId, setDetailId] = useState(null);
  const [openErrors, setOpenErrors] = useState(new Set());
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    getStores()
      .then((result) => {
        if (active) setData(result?.data ?? result);
      })
      .catch((failure) => {
        if (active) setError(failure.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [refreshKey, attempt]);

  function toggleErrors(id) {
    setOpenErrors((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  if (loading && !data) return <div style={{ padding: 24, color: "var(--text-secondary)", fontSize: 13 }}>Loading stores…</div>;
  if (error) {
    return (
      <div role="alert" style={{ marginTop: 16, padding: 14, borderRadius: 10, border: "1px solid rgba(239,68,68,0.4)", background: "rgba(239,68,68,0.10)", color: "#fca5a5", fontSize: 12 }}>
        {error}{" "}
        <button type="button" onClick={() => setAttempt((value) => value + 1)} style={{ border: 0, background: "transparent", color: "#fff", textDecoration: "underline", cursor: "pointer", fontWeight: 800 }}>Retry</button>
      </div>
    );
  }

  const stores = data?.stores || [];
  // Verified tracked URLs per store, supplied by the stores route. A missing
  // entry means "not counted yet", which renders as 0 with the note, never as a
  // blank that could be mistaken for "not tracked".
  const trackedUrls = data?.tracked_urls || {};
  const detail = stores.find((store) => store.id === detailId);
  return (
    <div data-testid="stores-tab">
      <div style={{ marginTop: 14, display: "flex", gap: 7, flexWrap: "wrap" }}>
        {stores.map((store) => <StoreChip key={store.id} store={store} onClick={() => setDetailId(store.id)} />)}
      </div>

      <div className="pi-stores-table" style={{ marginTop: 14, overflowX: "auto", border: "1px solid var(--border-subtle)", borderRadius: 12 }} data-testid="stores-table">
        <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 1320 }}>
          <thead>
            <tr style={{ fontSize: 9, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 0.4, background: "rgba(15,18,26,0.96)" }}>
              <th style={{ position: "sticky", left: 0, zIndex: 1, background: "rgba(15,18,26,0.98)", padding: "9px 8px", textAlign: "left" }}>Store</th>
              <th style={{ padding: "9px 7px", textAlign: "left" }}>Platform</th>
              <th style={{ padding: "9px 7px", textAlign: "left" }}>Extraction</th>
              <th style={{ padding: "9px 7px", textAlign: "left" }}>Status / scope</th>
              <th style={{ padding: "9px 7px", textAlign: "left" }}>Last full</th>
              <th style={{ padding: "9px 7px", textAlign: "left" }}>Tracked</th>
              <th style={{ padding: "9px 7px", textAlign: "right" }} title="Tracked from verified matches only">Tracked URLs</th>
              <th style={{ padding: "9px 7px", textAlign: "right" }}>Products</th>
              <th style={{ padding: "9px 7px", textAlign: "right" }}>Coverage</th>
              <th style={{ padding: "9px 7px", textAlign: "right" }}>Parse rate</th>
              <th style={{ padding: "9px 7px", textAlign: "right" }}>Duration</th>
              <th style={{ padding: "9px 7px", textAlign: "right" }}>Cost</th>
              <th style={{ padding: "9px 7px", textAlign: "left" }}>Errors</th>
              <th style={{ padding: "9px 7px", textAlign: "left" }}>Brand source</th>
              <th style={{ padding: "9px 7px", textAlign: "left" }}>Barcodes</th>
              <th style={{ padding: "9px 7px", textAlign: "left" }}>Stock source</th>
              <th style={{ padding: "9px 7px", textAlign: "left" }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {stores.map((store) => (
              <tr key={store.id} style={{ borderTop: "1px solid var(--border-subtle)", fontSize: 10 }} data-testid={`store-row-${store.domain}`}>
                <td style={{ position: "sticky", left: 0, zIndex: 1, background: "rgba(15,18,26,0.98)", padding: "8px" }}>
                  <div style={{ color: "#fff", fontWeight: 800 }}>{store.domain}</div>
                  {store.is_own && <div style={{ color: "#7dd3fc", fontSize: 9 }}>our store</div>}
                </td>
                <td style={{ padding: "8px 7px", color: "var(--text-secondary)" }}>{PLATFORM_LABELS[store.platform] || store.platform}</td>
                <td style={{ padding: "8px 7px", color: "var(--text-secondary)" }}>{STORE_ROUTE_LABELS[store.extraction_route] || store.extraction_route}</td>
                <td style={{ padding: "8px 7px" }}><StatusPill status={store.latest?.status} scope={store.latest?.scope} /></td>
                <td style={{ padding: "8px 7px", color: "var(--text-secondary)" }}>{formatDateTime(store.last_successful_full_at)}</td>
                <td style={{ padding: "8px 7px", color: "var(--text-secondary)" }}>{formatDateTime(store.last_tracked_at)}</td>
                <td style={{ padding: "8px 7px", textAlign: "right" }} data-testid={`store-tracked-${store.domain}`}>
                  {store.is_own ? (
                    <span style={{ color: "var(--text-muted)" }}>—</span>
                  ) : (
                    <>
                      <div style={{ color: "#fff", fontWeight: 800 }}>{formatNumber(trackedUrls[store.id] ?? 0)}</div>
                      <div style={{ color: "var(--text-muted)", fontSize: 9, maxWidth: 150 }}>tracked from verified matches only</div>
                    </>
                  )}
                </td>
                <td style={{ padding: "8px 7px", textAlign: "right", color: "var(--text-secondary)" }}>{store.products === null ? "—" : formatNumber(store.products)}</td>
                <td style={{ padding: "8px 7px", textAlign: "right", color: "var(--text-secondary)" }}>{store.coverage ? `${formatNumber(store.coverage.read)} / ${formatNumber(store.coverage.expected)} (${store.coverage.pct}%)` : "—"}</td>
                <td style={{ padding: "8px 7px", textAlign: "right", color: "var(--text-secondary)" }}>{store.price_parse_rate === null ? "—" : formatPct(store.price_parse_rate)}</td>
                <td style={{ padding: "8px 7px", textAlign: "right", color: "var(--text-secondary)" }}>{formatDuration(store.duration_sec)}</td>
                <td style={{ padding: "8px 7px", textAlign: "right", color: "#6ee7b7" }}>US${Number(store.cost_usd || 0).toFixed(2)}</td>
                <td style={{ padding: "8px 7px" }}>
                  <button type="button" onClick={() => toggleErrors(store.id)} aria-expanded={openErrors.has(store.id)} style={{ border: 0, background: "transparent", color: store.errors?.length ? "#fca5a5" : "var(--text-muted)", fontSize: 10, fontWeight: 800, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: 3 }}>
                    {openErrors.has(store.id) ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
                    {store.errors?.length || 0}
                  </button>
                  {openErrors.has(store.id) && (
                    <div style={{ marginTop: 5, display: "grid", gap: 3, maxWidth: 260 }}>
                      {(store.errors || []).slice(0, 6).map((item, index) => (
                        <div key={`${store.id}-${index}`} style={{ color: "#fca5a5", fontSize: 9 }}>{item.class || "error"}: {item.message || ""}</div>
                      ))}
                      {!store.errors?.length && <div style={{ color: "var(--text-muted)", fontSize: 9 }}>No errors.</div>}
                    </div>
                  )}
                </td>
                <td style={{ padding: "8px 7px", color: "var(--text-secondary)" }}>{BRAND_SOURCE_LABELS[store.brand_source] || store.brand_source}</td>
                <td style={{ padding: "8px 7px", color: "var(--text-secondary)" }}>{BARCODE_SOURCE_LABELS[store.barcode_source] || store.barcode_source}</td>
                <td style={{ padding: "8px 7px", color: "var(--text-secondary)" }}>{STOCK_SOURCE_LABELS[store.stock_source] || store.stock_source}</td>
                <td style={{ padding: "8px 7px" }}>
                  <button type="button" onClick={() => onScanStores?.([store.id])} style={{ ...inputStyle, color: "#7dd3fc", borderColor: "rgba(56,189,248,0.35)", background: "rgba(56,189,248,0.08)" }}>
                    Scan this store
                  </button>
                  <div style={{ marginTop: 4, fontSize: 9, color: "var(--text-muted)" }}>
                    Apify fallback: {store.apify_fallback_enabled ? "on" : "off"} (cap US$0)
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="pi-stores-cards">
        {stores.map((store) => (
          <div key={store.id} style={{ border: "1px solid var(--border-subtle)", borderRadius: 10, background: "var(--bg-card)", padding: 11 }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "flex-start" }}>
              <div>
                <div style={{ color: "#fff", fontWeight: 800, fontSize: 12 }}>{store.domain}</div>
                <div style={{ color: "var(--text-muted)", fontSize: 10 }}>{PLATFORM_LABELS[store.platform] || store.platform} · {STORE_ROUTE_LABELS[store.extraction_route] || store.extraction_route}</div>
              </div>
              <StatusPill status={store.latest?.status} scope={store.latest?.scope} />
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 5, marginTop: 8, fontSize: 10, color: "var(--text-secondary)" }}>
              <div><span style={{ color: "var(--text-muted)" }}>Last full</span><div>{formatDateTime(store.last_successful_full_at)}</div></div>
              <div><span style={{ color: "var(--text-muted)" }}>Products</span><div>{store.products === null ? "—" : formatNumber(store.products)}</div></div>
              <div><span style={{ color: "var(--text-muted)" }}>Coverage</span><div>{store.coverage ? `${store.coverage.pct}%` : "—"}</div></div>
              <div><span style={{ color: "var(--text-muted)" }}>Errors</span><div style={{ color: store.errors?.length ? "#fca5a5" : "var(--text-secondary)" }}>{store.errors?.length || 0}</div></div>
              <div style={{ gridColumn: "1 / -1" }} data-testid={`store-tracked-card-${store.domain}`}>
                <span style={{ color: "var(--text-muted)" }}>Tracked URLs</span>
                <div style={{ color: "#fff", fontWeight: 800 }}>
                  {store.is_own ? "—" : formatNumber(trackedUrls[store.id] ?? 0)}
                  {!store.is_own && <span style={{ color: "var(--text-muted)", fontWeight: 400 }}> tracked from verified matches only</span>}
                </div>
              </div>
            </div>
            <div style={{ display: "flex", gap: 6, marginTop: 9 }}>
              <button type="button" onClick={() => setDetailId(store.id)} style={{ ...inputStyle, color: "var(--text-secondary)" }}>Details</button>
              <button type="button" onClick={() => onScanStores?.([store.id])} style={{ ...inputStyle, color: "#7dd3fc", borderColor: "rgba(56,189,248,0.35)", background: "rgba(56,189,248,0.08)" }}>Scan this store</button>
            </div>
          </div>
        ))}
      </div>

      {stores.length === 0 && (
        <div style={{ marginTop: 16, padding: 24, textAlign: "center", borderRadius: 12, border: "1px solid var(--border-subtle)", background: "var(--bg-card)", color: "var(--text-secondary)", fontSize: 12 }}>
          No stores seeded.
        </div>
      )}

      {detail && (
        <div style={{ marginTop: 16, padding: 16, borderRadius: 14, border: "1px solid rgba(56,189,248,0.3)", background: "rgba(56,189,248,0.05)" }} data-testid="store-detail">
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
            <div>
              <h2 style={{ fontSize: 15, fontWeight: 800, color: "#fff" }}>{detail.domain}</h2>
              <p style={{ fontSize: 11, color: "var(--text-secondary)", marginTop: 3 }}>{detail.display_name} · {PLATFORM_LABELS[detail.platform] || detail.platform} · {STORE_ROUTE_LABELS[detail.extraction_route] || detail.extraction_route}</p>
            </div>
            <button type="button" onClick={() => setDetailId(null)} style={{ ...inputStyle, color: "var(--text-secondary)" }}>Close</button>
          </div>
          <div style={{ display: "grid", gap: 8, gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))", marginTop: 12, fontSize: 11 }}>
            <div><span style={{ color: "var(--text-muted)" }}>Health</span><div><StatusPill status={detail.latest?.status} scope={detail.latest?.scope} /></div></div>
            <div><span style={{ color: "var(--text-muted)" }}>Requests</span><div>{formatNumber(detail.request_count || 0)}</div></div>
            <div><span style={{ color: "var(--text-muted)" }}>Duration</span><div>{formatDuration(detail.duration_sec)}</div></div>
            <div><span style={{ color: "var(--text-muted)" }}>Cost</span><div>US${Number(detail.cost_usd || 0).toFixed(2)}</div></div>
            <div><span style={{ color: "var(--text-muted)" }}>Error class</span><div>{detail.error_class || "—"}</div></div>
            <div><span style={{ color: "var(--text-muted)" }}>Note</span><div>{detail.note || "—"}</div></div>
          </div>
          {detail.latest?.errors?.length > 0 && (
            <div style={{ marginTop: 10, display: "grid", gap: 4 }}>
              {detail.latest.errors.map((item, index) => (
                <div key={`${detail.id}-detail-${index}`} style={{ fontSize: 10, color: "#fca5a5" }}>{item.class || "error"}: {item.message || ""} {item.url ? `· ${item.url}` : ""}</div>
              ))}
            </div>
          )}
        </div>
      )}

      <section style={{ marginTop: 18, padding: 14, borderRadius: 12, border: "1px solid var(--border-subtle)", background: "var(--bg-card)" }}>
        <h2 style={{ fontSize: 14, fontWeight: 800, color: "#fff" }}>Scan history</h2>
        <div className="pi-scan-table" style={{ marginTop: 10, overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 900 }}>
            <thead>
              <tr style={{ fontSize: 9, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 0.4 }}>
                <th style={{ padding: "7px 6px", textAlign: "left" }}>Scan</th>
                <th style={{ padding: "7px 6px", textAlign: "left" }}>Started</th>
                <th style={{ padding: "7px 6px", textAlign: "left" }}>Mode / scope</th>
                <th style={{ padding: "7px 6px", textAlign: "left" }}>Stores</th>
                <th style={{ padding: "7px 6px", textAlign: "right" }}>Duration</th>
                <th style={{ padding: "7px 6px", textAlign: "right" }}>Requests</th>
                <th style={{ padding: "7px 6px", textAlign: "right" }}>Cost</th>
                <th style={{ padding: "7px 6px", textAlign: "right" }}>Errors</th>
                <th style={{ padding: "7px 6px", textAlign: "left" }}>Triggered by</th>
              </tr>
            </thead>
            <tbody>
              {(data?.scans || []).length === 0 && (
                <tr><td colSpan={9} style={{ padding: 14, color: "var(--text-muted)", fontSize: 11 }}>No scans yet.</td></tr>
              )}
              {(data?.scans || []).map((scan) => {
                const summary = summariseScan(scan, scan.stores || []);
                return (
                  <tr key={scan.id} style={{ borderTop: "1px solid var(--border-subtle)", fontSize: 11 }}>
                    <td style={{ padding: "7px 6px", color: "#fff", fontWeight: 700 }} title={String(scan.id)}>{formatDateTime(scan.created_at)}</td>
                    <td style={{ padding: "7px 6px", color: "var(--text-secondary)" }}>{formatDateTime(scan.created_at)}</td>
                    <td style={{ padding: "7px 6px", color: "var(--text-secondary)" }}>{MODE_LABELS[scan.mode] || scan.mode} · {SCOPE_LABELS[scan.scope] || scan.scope}</td>
                    <td style={{ padding: "7px 6px", color: "var(--text-secondary)" }}>{summary.text}</td>
                    <td style={{ padding: "7px 6px", textAlign: "right", color: "var(--text-secondary)" }}>{formatDuration(scan.duration_sec)}</td>
                    <td style={{ padding: "7px 6px", textAlign: "right", color: "var(--text-secondary)" }}>{formatNumber(scan.request_count || 0)}</td>
                    <td style={{ padding: "7px 6px", textAlign: "right", color: "#6ee7b7" }}>US${Number(scan.cost_usd || 0).toFixed(2)}</td>
                    <td style={{ padding: "7px 6px", textAlign: "right", color: scan.errors ? "#fca5a5" : "var(--text-muted)" }}>{scan.errors || 0}</td>
                    <td style={{ padding: "7px 6px", color: "var(--text-muted)" }}>{scan.triggered_by ? `User ${String(scan.triggered_by).slice(0, 8)}` : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="pi-scan-cards" data-testid="scan-cards">
          {(data?.scans || []).length === 0 && (
            <div style={{ padding: 10, color: "var(--text-muted)", fontSize: 11 }}>No scans yet.</div>
          )}
          {(data?.scans || []).map((scan) => {
            const summary = summariseScan(scan, scan.stores || []);
            return (
              <div key={scan.id} style={{ border: "1px solid var(--border-subtle)", borderRadius: 10, background: "rgba(15,18,26,0.6)", padding: 11 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                  <span style={{ color: "#fff", fontWeight: 800, fontSize: 11 }} title={String(scan.id)}>{formatDateTime(scan.created_at)}</span>
                  <span style={{ color: "var(--text-muted)", fontSize: 10 }}>{formatDuration(scan.duration_sec)}</span>
                </div>
                <div style={{ marginTop: 4, color: "var(--text-secondary)", fontSize: 10 }}>
                  {MODE_LABELS[scan.mode] || scan.mode} · {SCOPE_LABELS[scan.scope] || scan.scope}
                </div>
                <div style={{ marginTop: 4, color: "var(--text-secondary)", fontSize: 10 }}>{summary.text}</div>
                <div style={{ marginTop: 6, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4, fontSize: 10, color: "var(--text-secondary)" }}>
                  <div><span style={{ color: "var(--text-muted)" }}>Duration</span><div>{formatDuration(scan.duration_sec)}</div></div>
                  <div><span style={{ color: "var(--text-muted)" }}>Requests</span><div>{formatNumber(scan.request_count || 0)}</div></div>
                  <div><span style={{ color: "var(--text-muted)" }}>Cost</span><div>US${Number(scan.cost_usd || 0).toFixed(2)}</div></div>
                  <div><span style={{ color: "var(--text-muted)" }}>Errors</span><div style={{ color: scan.errors ? "#fca5a5" : "var(--text-secondary)" }}>{scan.errors || 0}</div></div>
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

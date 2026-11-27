"use client";

import { useCallback, useState } from "react";
import { X } from "lucide-react";

import { getChanges } from "@/lib/productIntel/api.js";
import { EVENT_LABELS, STOCK_EVENT_TYPES, stockTransition } from "@/lib/productIntel/constants.js";
import { eventLabel, formatDateTime, formatGap, formatLkr, stockLabel } from "@/lib/productIntel/format.js";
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

function PriceChart({ history }) {  const points = history
    .map((event, index) => ({
      index,
      value: Number(event.current_value?.price ?? event.previous_value?.price),
      label: event.observed_at,
    }))
    .filter((point) => Number.isFinite(point.value));
  if (points.length < 2) return <div style={{ fontSize: 11, color: "var(--text-muted)" }}>No chartable price points yet.</div>;
  const values = points.map((point) => point.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const width = 420;
  const height = 140;
  const padded = max === min ? 1 : max - min;
  const path = points
    .map((point, index) => {
      const x = 20 + (index * (width - 40)) / Math.max(1, points.length - 1);
      const y = height - 20 - ((point.value - min) * (height - 40)) / padded;
      return `${index === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return (
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Product price history" style={{ width: "100%", maxWidth: 520, height: "auto" }}>
      <line x1="20" y1={height - 20} x2={width - 20} y2={height - 20} stroke="rgba(148,163,184,0.22)" />
      <line x1="20" y1="20" x2="20" y2={height - 20} stroke="rgba(148,163,184,0.22)" />
      <path d={path} fill="none" stroke="#22d3ee" strokeWidth="2" />
      {points.map((point, index) => {
        const x = 20 + (index * (width - 40)) / Math.max(1, points.length - 1);
        const y = height - 20 - ((point.value - min) * (height - 40)) / padded;
        return <circle key={`${point.label}-${index}`} cx={x} cy={y} r="3" fill="#a5f3fc" />;
      })}
      <text x="22" y="15" fill="#94a3b8" fontSize="10">{formatLkr(max)}</text>
      <text x="22" y={height - 5} fill="#94a3b8" fontSize="10">{formatLkr(min)}</text>
    </svg>
  );
}

export default function PriceChangesTab({ params, setParams, refreshKey, skeleton }) {
  const loadChanges = useCallback(
    (options = {}) => getChanges(params, options),
    [params],
  );
  const { data, loading, error, reload } = useCachedResource(
    `changes?${params.toString()}#${refreshKey}`,
    loadChanges,
    { initial: null },
  );
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);

  async function openHistory(row) {
    setDetailLoading(true);
    setDetail({ offer: { title: row.title, source_url: row.source_url }, history: [], snapshot_count: row.snapshot_count });
    try {
      const result = await getChanges({ offer_id: row.offer_id });
      const payload = result?.data ?? result;
      setDetail({ ...payload, offer: payload.offer || { title: row.title } });
    } catch (failure) {
      setDetail({ offer: { title: row.title }, history: [], snapshot_count: 0, error: failure.message });
    } finally {
      setDetailLoading(false);
    }
  }

  function update(key, value) {
    setParams({ [key]: value, page: "1" });
  }

  if (loading && !data) {
    return skeleton || <div style={{ padding: 24, color: "var(--text-secondary)", fontSize: 13 }}>Loading price changes…</div>;
  }
  if (error && !data) {
    return (
      <div role="alert" style={{ marginTop: 16, padding: 14, borderRadius: 10, border: "1px solid rgba(239,68,68,0.4)", background: "rgba(239,68,68,0.10)", color: "#fca5a5", fontSize: 12 }}>
        {error.message}{" "}
        <button type="button" onClick={reload} style={{ border: 0, background: "transparent", color: "#fff", textDecoration: "underline", cursor: "pointer", fontWeight: 800 }}>Retry</button>
      </div>
    );
  }

  const rows = data?.rows || [];
  const options = data?.filter_options || { events: [], stores: [], brands: [] };
  const hasFilters = ["event", "store", "brand", "from", "to", "matchedOnly", "q"].some((key) => params.get(key));
  // Stores whose tracked slice is small enough that few price changes are
  // expected. The list is read-only; it never changes what is tracked.
  const smallSlices = data?.tracked_small_slices || [];
  const smallSliceNote = smallSlices.length
    ? `Price changes are only tracked for verified matches. ${smallSlices
        .slice(0, 4)
        .map((store) => `${store.domain} (${store.tracked_urls})`)
        .join(", ")}${smallSlices.length > 4 ? ` and ${smallSlices.length - 4} more` : ""} ${
        smallSlices.length === 1 ? "tracks" : "track"
      } fewer than ${data?.small_slice_threshold ?? 50} URLs.`
    : null;

  return (
    <div data-testid="changes-tab">
      {smallSliceNote && (
        <div
          data-testid="changes-tracked-note"
          style={{ marginTop: 12, padding: "9px 11px", borderRadius: 9, border: "1px solid rgba(56,189,248,0.25)", background: "rgba(56,189,248,0.07)", color: "#bae6fd", fontSize: 11, lineHeight: 1.6 }}
        >
          {smallSliceNote}
        </div>
      )}
      <div style={{ marginTop: 14, padding: 12, borderRadius: 12, border: "1px solid var(--border-subtle)", background: "var(--bg-card)", display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
        <label style={{ display: "grid", gap: 4, fontSize: 10, color: "var(--text-muted)", fontWeight: 800, textTransform: "uppercase" }}>
          Event
          <select value={params.get("event") || ""} onChange={(event) => update("event", event.target.value)} style={inputStyle}>
            <option value="">All events</option>
            {options.events.map((value) => <option key={value} value={value}>{EVENT_LABELS[value] || value}</option>)}
          </select>
        </label>
        <label style={{ display: "grid", gap: 4, fontSize: 10, color: "var(--text-muted)", fontWeight: 800, textTransform: "uppercase" }}>
          Store
          <select value={params.get("store") || ""} onChange={(event) => update("store", event.target.value)} style={inputStyle}>
            <option value="">All stores</option>
            {(options.stores || []).map((store) => {
              const value = typeof store === "string" ? store : store.id;
              const label = typeof store === "string" ? store : store.domain;
              return <option key={value} value={value}>{label}</option>;
            })}
          </select>
        </label>
        <label style={{ display: "grid", gap: 4, fontSize: 10, color: "var(--text-muted)", fontWeight: 800, textTransform: "uppercase" }}>
          Brand
          <select value={params.get("brand") || ""} onChange={(event) => update("brand", event.target.value)} style={inputStyle}>
            <option value="">All brands</option>
            {options.brands.map((brand) => <option key={brand} value={brand}>{brand}</option>)}
          </select>
        </label>
        <label style={{ display: "grid", gap: 4, fontSize: 10, color: "var(--text-muted)", fontWeight: 800, textTransform: "uppercase" }}>
          From
          <input type="date" value={params.get("from") || ""} onChange={(event) => update("from", event.target.value)} style={inputStyle} />
        </label>
        <label style={{ display: "grid", gap: 4, fontSize: 10, color: "var(--text-muted)", fontWeight: 800, textTransform: "uppercase" }}>
          To
          <input type="date" value={params.get("to") || ""} onChange={(event) => update("to", event.target.value)} style={inputStyle} />
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11, color: "var(--text-secondary)" }}>
          <input type="checkbox" checked={params.get("matchedOnly") === "1"} onChange={(event) => update("matchedOnly", event.target.checked ? "1" : "")} />
          Matched products only
        </label>
        <label style={{ display: "grid", gap: 4, fontSize: 10, color: "var(--text-muted)", fontWeight: 800, textTransform: "uppercase", minWidth: 160, flex: 1 }}>
          Search
          <SearchInput value={params.get("q") || ""} onCommit={(next) => update("q", next)} placeholder="Product or store" />
        </label>
        <span style={{ fontSize: 11, color: "var(--text-secondary)" }}>{data?.total ?? 0} events</span>
        {hasFilters && (
          <button type="button" onClick={() => setParams({ event: "", store: "", brand: "", from: "", to: "", matchedOnly: "", q: "", page: "1" })} style={{ border: 0, background: "transparent", color: "#7dd3fc", fontWeight: 800, cursor: "pointer", textDecoration: "underline" }}>
            Clear all
          </button>
        )}
      </div>

      {rows.length === 0 ? (
        <div style={{ marginTop: 16, padding: 24, textAlign: "center", borderRadius: 12, border: "1px solid var(--border-subtle)", background: "var(--bg-card)", color: "var(--text-secondary)", fontSize: 12 }} data-testid="changes-empty">
          {hasFilters ? "No results for these filters." : "A baseline is captured; changes appear after the second Complete scan of a store."}
        </div>
      ) : (
        <>
        <div className="pi-changes-table" style={{ marginTop: 14, overflowX: "auto", border: "1px solid var(--border-subtle)", borderRadius: 12 }}>
          <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 1100 }}>
            <thead>
              <tr style={{ fontSize: 10, color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: 0.5, background: "rgba(15,18,26,0.96)" }}>
                <th style={{ padding: "9px 8px", textAlign: "left" }}>When</th>
                <th style={{ padding: "9px 8px", textAlign: "left" }}>Event</th>
                <th style={{ padding: "9px 8px", textAlign: "left" }}>Competitor</th>
                <th style={{ padding: "9px 8px", textAlign: "left" }}>Product</th>
                <th style={{ padding: "9px 8px", textAlign: "right" }}>Previous</th>
                <th style={{ padding: "9px 8px", textAlign: "right" }}>Current</th>
                <th style={{ padding: "9px 8px", textAlign: "right" }}>Change</th>
                <th style={{ padding: "9px 8px", textAlign: "left" }}>Stock</th>
                <th style={{ padding: "9px 8px", textAlign: "left" }}>Scan</th>
                <th style={{ padding: "9px 8px" }} />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} style={{ borderTop: "1px solid var(--border-subtle)", fontSize: 11 }}>
                  <td style={{ padding: "8px", color: "var(--text-secondary)", whiteSpace: "nowrap" }}>{formatDateTime(row.observed_at)}</td>
                  <td style={{ padding: "8px", color: "#fff", fontWeight: 700 }}>{eventLabel(row.event_type)}</td>
                  <td style={{ padding: "8px", color: "var(--text-secondary)" }}>{row.store_domain}</td>
                  <td style={{ padding: "8px", color: "#fff" }}>
                    <div>{row.title || "—"}</div>
                    {row.source_url && <a href={row.source_url} target="_blank" rel="noreferrer" style={{ color: "#7dd3fc", fontSize: 10 }}>source</a>}
                  </td>
                  <td style={{ padding: "8px", textAlign: "right", color: "var(--text-secondary)" }}>{row.previous_value?.price !== undefined ? formatLkr(row.previous_value.price) : "—"}</td>
                  <td style={{ padding: "8px", textAlign: "right", color: "#fff" }}>{row.current_value?.price !== undefined ? formatLkr(row.current_value.price) : "—"}</td>
                  <td style={{ padding: "8px", textAlign: "right", color: row.change_lkr < 0 ? "#fca5a5" : row.change_lkr > 0 ? "#6ee7b7" : "var(--text-secondary)" }}>
                    {STOCK_EVENT_TYPES.has(row.event_type)
                      ? <span style={{ color: "var(--text-secondary)" }} data-testid="stock-transition">{stockTransition(row.event_type, row.previous_stock, row.current_stock)}</span>
                      : row.change_lkr !== null && row.change_lkr !== undefined ? formatGap(row.change_lkr, row.change_pct) : "—"}
                  </td>
                  <td style={{ padding: "8px", color: "var(--text-secondary)" }}>
                    {STOCK_EVENT_TYPES.has(row.event_type) ? "—" : stockLabel(row.stock_state || row.current_value?.stock)}
                  </td>
                  <td style={{ padding: "8px", color: "var(--text-muted)" }} title={row.scan_id ? String(row.scan_id) : undefined}>
                    {formatDateTime(row.observed_at)}
                  </td>
                  <td style={{ padding: "8px" }}>
                    <button type="button" onClick={() => openHistory(row)} style={{ border: 0, background: "transparent", color: "#7dd3fc", fontSize: 10, fontWeight: 800, cursor: "pointer", textDecoration: "underline" }}>
                      History
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="pi-changes-cards" data-testid="changes-cards">
          {rows.map((row) => (
            <div key={row.id} style={{ border: "1px solid var(--border-subtle)", borderRadius: 10, background: "var(--bg-card)", padding: 11 }}>
              <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "flex-start" }}>
                <div>
                  <div style={{ color: "#fff", fontWeight: 800, fontSize: 12 }}>{eventLabel(row.event_type)}</div>
                  <div style={{ color: "var(--text-muted)", fontSize: 10 }}>{formatDateTime(row.observed_at)} · {row.store_domain}</div>
                </div>
                <span style={{ color: row.change_lkr < 0 ? "#fca5a5" : row.change_lkr > 0 ? "#6ee7b7" : "var(--text-secondary)", fontSize: 11, fontWeight: 800, whiteSpace: "nowrap" }}>
                  {STOCK_EVENT_TYPES.has(row.event_type)
                    ? <span data-testid="stock-transition-card">{stockTransition(row.event_type, row.previous_stock, row.current_stock)}</span>
                    : row.change_lkr !== null && row.change_lkr !== undefined ? formatGap(row.change_lkr, row.change_pct) : "—"}
                </span>
              </div>
              <div style={{ marginTop: 7, color: "#fff", fontSize: 11 }}>{row.title || "—"}</div>
              <div style={{ marginTop: 5, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 5, fontSize: 10, color: "var(--text-secondary)" }}>
                <div><span style={{ color: "var(--text-muted)" }}>Previous</span><div>{row.previous_value?.price !== undefined ? formatLkr(row.previous_value.price) : "—"}</div></div>
                <div><span style={{ color: "var(--text-muted)" }}>Current</span><div>{row.current_value?.price !== undefined ? formatLkr(row.current_value.price) : "—"}</div></div>
                <div><span style={{ color: "var(--text-muted)" }}>Stock</span><div>{STOCK_EVENT_TYPES.has(row.event_type) ? stockTransition(row.event_type, row.previous_stock, row.current_stock) : stockLabel(row.stock_state || row.current_value?.stock)}</div></div>
                <div><span style={{ color: "var(--text-muted)" }}>Scan</span><div title={row.scan_id ? String(row.scan_id) : undefined}>{formatDateTime(row.observed_at)}</div></div>
              </div>
              <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                {row.source_url && <a href={row.source_url} target="_blank" rel="noreferrer" style={{ color: "#7dd3fc", fontSize: 10 }}>source</a>}
                <button type="button" onClick={() => openHistory(row)} style={{ border: 0, background: "transparent", color: "#7dd3fc", fontSize: 10, fontWeight: 800, cursor: "pointer", textDecoration: "underline" }}>History</button>
              </div>
            </div>
          ))}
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
        <div style={{ marginTop: 16, padding: 16, borderRadius: 14, border: "1px solid rgba(56,189,248,0.3)", background: "rgba(56,189,248,0.05)" }} data-testid="changes-history">
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
            <div>
              <h2 style={{ fontSize: 14, fontWeight: 800, color: "#fff" }}>{detail.offer?.title || "Price history"}</h2>
              <p style={{ fontSize: 11, color: "var(--text-secondary)" }}>{detail.offer?.source_url ? <a href={detail.offer.source_url} target="_blank" rel="noreferrer" style={{ color: "#7dd3fc" }}>source</a> : "Observed history"}</p>
            </div>
            <button type="button" onClick={() => setDetail(null)} aria-label="Close history" style={{ width: 28, height: 28, borderRadius: 7, border: "1px solid var(--border-subtle)", background: "transparent", color: "var(--text-secondary)", cursor: "pointer" }}><X size={13} /></button>
          </div>
          {detailLoading && <div style={{ marginTop: 10, fontSize: 12, color: "var(--text-secondary)" }}>Loading…</div>}
          {detail.error && <div style={{ marginTop: 10, fontSize: 12, color: "#fca5a5" }}>{detail.error}</div>}
          {!detailLoading && !detail.error && (
            <div style={{ marginTop: 10 }}>
              {detail.snapshot_count < 4 ? (
                <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>Not enough history ({detail.snapshot_count || 0} of 4 snapshots).</div>
              ) : (
                <PriceChart history={detail.history} />
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

"use client";

import { useCallback, useState } from "react";
import { ExternalLink, History, X } from "lucide-react";

import { getChanges } from "@/lib/productIntel/api.js";
import {
  STOCK_EVENT_TYPES,
  stockTransition,
} from "@/lib/productIntel/constants.js";
import {
  eventLabel,
  formatDateTime,
  formatGap,
  formatLkr,
  stockLabel,
} from "@/lib/productIntel/format.js";
import SearchInput from "./SearchInput";
import useCachedResource from "./useCachedResource";

const SUMMARY_CHIPS = [
  { value: "price_decrease", label: "Price drops" },
  { value: "price_increase", label: "Price increases" },
  { value: "sold_out", label: "Sold out" },
  { value: "back_in_stock", label: "Back in stock" },
];

const DATE_PRESETS = [
  { value: "24h", label: "24 h" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "custom", label: "Custom" },
];

function presetFrom(params) {
  if (params.get("from") || params.get("to")) return "custom";
  return params.get("range") || "30d";
}

function presetRange(preset) {
  if (preset === "custom") return { from: "", to: "" };
  const now = new Date();
  const days = preset === "24h" ? 1 : preset === "7d" ? 7 : 30;
  const from = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  return { from: from.toISOString().slice(0, 10), to: now.toISOString().slice(0, 10) };
}

function PriceChart({ history }) {
  const points = history
    .map((event, index) => ({
      index,
      value: Number(event.current_value?.price ?? event.previous_value?.price),
      label: event.observed_at,
    }))
    .filter((point) => Number.isFinite(point.value));
  if (points.length < 2) {
    return <div className="pi-small">No chartable price points yet.</div>;
  }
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
    <svg
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label="Product price history"
      style={{ width: "100%", maxWidth: 520, height: "auto" }}
    >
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

/** The value a Change column shows: a stock transition or a price delta. */
function ChangeValue({ row, testId }) {
  if (STOCK_EVENT_TYPES.has(row.event_type)) {
    return (
      <span style={{ color: "var(--text-secondary)" }} data-testid={testId}>
        {stockTransition(row.event_type, row.previous_stock, row.current_stock)}
      </span>
    );
  }
  if (row.change_lkr === null || row.change_lkr === undefined) return <>—</>;
  return <>{formatGap(row.change_lkr, row.change_pct)}</>;
}

export default function PriceChangesTab({ params, setParams, refreshKey, skeleton }) {
  const loadChanges = useCallback((options = {}) => getChanges(params, options), [params]);
  const { data, loading, error, reload } = useCachedResource(
    `changes?${params.toString()}#${refreshKey}`,
    loadChanges,
    { initial: null },
  );
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);

  async function openHistory(row) {
    setDetailLoading(true);
    setDetail({
      offer: { title: row.title, source_url: row.source_url },
      history: [],
      snapshot_count: row.snapshot_count,
    });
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

  function update(next) {
    setParams({ ...next, page: "1" });
  }

  if (loading && !data) {
    return skeleton || <div className="pi-muted" style={{ padding: 24 }}>Loading price changes…</div>;
  }
  if (error && !data) {
    return (
      <div role="alert" className="pi-notice pi-notice-error" style={{ marginTop: 16 }}>
        {error.message} <button type="button" className="pi-link-button" onClick={reload}>Retry</button>
      </div>
    );
  }

  const rows = data?.rows || [];
  const options = data?.filter_options || { events: [], stores: [], brands: [] };
  const preset = presetFrom(params);
  const event = params.get("event") || "";
  const hasFilters = ["event", "store", "brand", "from", "to", "matchedOnly", "q"].some((key) =>
    params.get(key),
  );

  // The chip counts describe the whole window, not the current page, so a chip
  // always states how many events it would show.
  const counts = data?.event_counts || {};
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
      {smallSliceNote ? (
        <div className="pi-notice pi-notice-info" data-testid="changes-tracked-note">
          {smallSliceNote}
        </div>
      ) : null}

      <div style={{ marginTop: 12, display: "grid", gap: 10 }}>
        <div className="pi-chip-row" role="group" aria-label="Filter by change type">
          <button
            type="button"
            className="pi-chip"
            aria-pressed={!event}
            onClick={() => update({ event: "" })}
          >
            All changes <span className="pi-chip-count">{data?.total ?? 0}</span>
          </button>
          {SUMMARY_CHIPS.map((chip) => (
            <button
              key={chip.value}
              type="button"
              className="pi-chip"
              aria-pressed={event === chip.value}
              onClick={() => update({ event: event === chip.value ? "" : chip.value })}
              data-testid={`changes-chip-${chip.value}`}
            >
              {chip.label} <span className="pi-chip-count">{counts[chip.value] ?? 0}</span>
            </button>
          ))}
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
          <div style={{ display: "grid", gap: 4 }}>
            <span className="pi-label">Period</span>
            <div className="pi-chip-row" role="group" aria-label="Date range">
              {DATE_PRESETS.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className="pi-chip"
                  aria-pressed={preset === option.value}
                  onClick={() => {
                    if (option.value === "custom") {
                      update({ range: "custom" });
                      return;
                    }
                    const range = presetRange(option.value);
                    update({ range: option.value, from: range.from, to: range.to });
                  }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          {preset === "custom" ? (
            <>
              <label style={{ display: "grid", gap: 4 }}>
                <span className="pi-label">From</span>
                <input
                  type="date"
                  value={params.get("from") || ""}
                  onChange={(event) => update({ from: event.target.value, range: "custom" })}
                  className="pi-control"
                />
              </label>
              <label style={{ display: "grid", gap: 4 }}>
                <span className="pi-label">To</span>
                <input
                  type="date"
                  value={params.get("to") || ""}
                  onChange={(event) => update({ to: event.target.value, range: "custom" })}
                  className="pi-control"
                />
              </label>
            </>
          ) : null}
          <label style={{ display: "grid", gap: 4 }}>
            <span className="pi-label">Store</span>
            <select
              value={params.get("store") || ""}
              onChange={(event) => update({ store: event.target.value })}
              className="pi-control"
              aria-label="Store"
            >
              <option value="">All stores</option>
              {(options.stores || []).map((store) => {
                const value = typeof store === "string" ? store : store.id;
                const label = typeof store === "string" ? store : store.domain;
                return (
                  <option key={value} value={value}>
                    {label}
                  </option>
                );
              })}
            </select>
          </label>
          <label style={{ display: "grid", gap: 4 }}>
            <span className="pi-label">Brand</span>
            <select
              value={params.get("brand") || ""}
              onChange={(event) => update({ brand: event.target.value })}
              className="pi-control"
              aria-label="Brand"
            >
              <option value="">All brands</option>
              {options.brands.map((brand) => (
                <option key={brand} value={brand}>
                  {brand}
                </option>
              ))}
            </select>
          </label>
          <label style={{ display: "grid", gap: 4, flex: "1 1 180px", minWidth: 150 }}>
            <span className="pi-label">Search</span>
            <SearchInput
              value={params.get("q") || ""}
              onCommit={(next) => update({ q: next })}
              placeholder="Product or store"
            />
          </label>
          {hasFilters ? (
            <button
              type="button"
              className="pi-link-button"
              onClick={() =>
                setParams({
                  event: "",
                  store: "",
                  brand: "",
                  from: "",
                  to: "",
                  range: "",
                  matchedOnly: "",
                  q: "",
                  page: "1",
                })
              }
            >
              Clear all
            </button>
          ) : null}
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="pi-card" style={{ marginTop: 16, padding: 24, textAlign: "center" }} data-testid="changes-empty">
          <div style={{ color: "#fff", fontWeight: 600, fontSize: 13 }}>
            {hasFilters ? "No changes match these filters" : "No price changes yet"}
          </div>
          <p className="pi-muted" style={{ marginTop: 6 }}>
            A baseline is captured. Changes appear after the second complete scan of a store.
          </p>
        </div>
      ) : (
        <>
          <div className="pi-changes-table pi-card" style={{ marginTop: 14, overflowX: "auto" }}>
            <table className="pi-table" style={{ minWidth: 620 }}>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Change</th>
                  <th>Store</th>
                  <th>Product</th>
                  <th className="pi-num">Previous</th>
                  <th className="pi-num">Now</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const stock = STOCK_EVENT_TYPES.has(row.event_type);
                  return (
                    <tr key={row.id}>
                      <td className="pi-small" style={{ whiteSpace: "nowrap" }}>
                        {formatDateTime(row.observed_at)}
                      </td>
                      <td>
                        <div style={{ color: "#fff", fontWeight: 600 }}>{eventLabel(row.event_type)}</div>
                        <div className="pi-small" style={{ marginTop: 2 }}>
                          <ChangeValue row={row} testId="stock-transition" />
                        </div>
                      </td>
                      <td className="pi-small">{row.store_domain}</td>
                      <td style={{ minWidth: 220 }}>
                        <div style={{ color: "#fff", maxWidth: 340 }}>{row.title || "Unknown product"}</div>
                        {stock ? <div className="pi-small" style={{ marginTop: 2 }}>{stockLabel(row.stock_state)}</div> : null}
                      </td>
                      <td className="pi-num">
                        {row.previous_value?.price !== undefined ? formatLkr(row.previous_value.price) : "—"}
                      </td>
                      <td className="pi-num" style={{ color: stock ? "var(--text-secondary)" : "#fff" }}>
                        {stock
                          ? stockTransition(row.event_type, row.previous_stock, row.current_stock)
                          : row.current_value?.price !== undefined
                            ? formatLkr(row.current_value.price)
                            : "—"}
                      </td>
                      <td>
                        <div style={{ display: "flex", gap: 6 }}>
                          {row.source_url ? (
                            <a
                              href={row.source_url}
                              target="_blank"
                              rel="noreferrer"
                              aria-label={`Open ${row.store_domain} in a new tab`}
                              style={{ color: "var(--accent)", display: "inline-flex" }}
                            >
                              <ExternalLink size={13} />
                            </a>
                          ) : null}
                          <button
                            type="button"
                            onClick={() => openHistory(row)}
                            aria-label={`Price history for ${row.title || "this product"}`}
                            title="Price history"
                            style={{ border: 0, background: "transparent", color: "var(--accent)", cursor: "pointer", padding: 0, display: "inline-flex" }}
                          >
                            <History size={13} />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="pi-changes-cards" data-testid="changes-cards">
            {rows.map((row) => (
              <div key={row.id} className="pi-card" style={{ padding: 12 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "baseline" }}>
                  <div style={{ color: "#fff", fontWeight: 600, fontSize: 13 }}>{eventLabel(row.event_type)}</div>
                  <div className="pi-small">{formatDateTime(row.observed_at)}</div>
                </div>
                <div style={{ marginTop: 5, color: "#fff", fontSize: 12 }}>{row.title || "Unknown product"}</div>
                <div className="pi-small" style={{ marginTop: 2 }}>{row.store_domain}</div>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginTop: 8 }}>
                  <span className="pi-small">
                    {row.previous_value?.price !== undefined ? formatLkr(row.previous_value.price) : "—"} →{" "}
                    {row.current_value?.price !== undefined ? formatLkr(row.current_value.price) : "—"}
                  </span>
                  <span style={{ color: "var(--text-secondary)", fontSize: 12 }}>
                    <ChangeValue row={row} testId="stock-transition-card" />
                  </span>
                </div>
                <div style={{ display: "flex", gap: 10, marginTop: 8 }}>
                  {row.source_url ? (
                    <a href={row.source_url} target="_blank" rel="noreferrer" aria-label="Open source in a new tab" style={{ color: "var(--accent)" }}>
                      <ExternalLink size={13} />
                    </a>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => openHistory(row)}
                    aria-label={`Price history for ${row.title || "this product"}`}
                    style={{ border: 0, background: "transparent", color: "var(--accent)", cursor: "pointer", padding: 0 }}
                  >
                    <History size={13} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {data && data.pages > 1 ? (
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, alignItems: "center", marginTop: 12 }} className="pi-muted">
          <button
            type="button"
            className="pi-control"
            disabled={data.page <= 1}
            onClick={() => setParams({ page: String(data.page - 1) })}
          >
            Previous
          </button>
          <span className="pi-num-left">
            Page {data.page} of {data.pages}
          </span>
          <button
            type="button"
            className="pi-control"
            disabled={data.page >= data.pages}
            onClick={() => setParams({ page: String(data.page + 1) })}
          >
            Next
          </button>
        </div>
      ) : null}

      {detail ? (
        <div className="pi-card" style={{ marginTop: 16, padding: 16 }} data-testid="changes-history">
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
            <div>
              <h2 style={{ fontSize: 14, fontWeight: 600, color: "#fff" }}>
                {detail.offer?.title || "Price history"}
              </h2>
              <div className="pi-small" style={{ marginTop: 3 }}>
                {detail.offer?.source_url ? (
                  <a href={detail.offer.source_url} target="_blank" rel="noreferrer" style={{ color: "var(--accent)", display: "inline-flex", alignItems: "center", gap: 3 }}>
                    Source <ExternalLink size={10} />
                  </a>
                ) : (
                  "Observed history"
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setDetail(null)}
              aria-label="Close history"
              className="pi-icon-button"
              style={{ width: 26, height: 26, border: "1px solid var(--border-subtle)", background: "transparent", color: "var(--text-secondary)", borderRadius: 7, cursor: "pointer" }}
            >
              <X size={13} />
            </button>
          </div>
          {detailLoading ? <div className="pi-muted" style={{ marginTop: 10 }}>Loading…</div> : null}
          {detail.error ? <div style={{ marginTop: 10, color: "#fca5a5", fontSize: 12 }}>{detail.error}</div> : null}
          {!detailLoading && !detail.error ? (
            <div style={{ marginTop: 10 }}>
              {detail.snapshot_count < 4 ? (
                <div className="pi-muted">
                  Not enough history yet ({detail.snapshot_count || 0} of 4 scans).
                </div>
              ) : (
                <PriceChart history={detail.history} />
              )}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import {
  ExternalLink,
  Filter as FilterIcon,
  History,
  Search as SearchIcon,
  X,
} from "lucide-react";

import PriceHistory from "./PriceHistory";
import { getChanges } from "@/lib/productIntel/api.js";
import {
  STATUS_EVENT_TYPES,
  STOCK_EVENT_TYPES,
  statusEventText,
  stockTransition,
} from "@/lib/productIntel/constants.js";
import {
  OFFER_STATUS_LABELS,
  PRIORITY_LABELS,
  PRIORITY_ORDER,
} from "@/lib/productIntel/offerStatus.js";
import {
  eventLabel,
  formatDateTime,
  formatGap,
  formatLkr,
  formatNumber,
  stockLabel,
} from "@/lib/productIntel/format.js";
import ProductIntelNotice from "./ProductIntelNotice";
import ProductThumb from "./ProductThumb";
import SearchInput from "./SearchInput";
import { OfferStatusTag, PriorityTag } from "./StatusTags";
import useCachedResource from "./useCachedResource";

/**
 * CHECKPOINT 14 D14.4 — Price Changes, rebuilt to the Price Comparison language.
 *
 * The owner's defects and the fix for each:
 *
 *   a. the tracked-URLs notice had no close and showed on every visit
 *      -> `ProductIntelNotice`: one line with an expandable "Show stores", an X
 *         (aria-label "Dismiss"), remembered in localStorage under a key that
 *         includes a short hash of the content, so it returns only when the list of
 *         stores changes.
 *   b. the table did not match Price Comparison
 *      -> the same `.pi-table` tokens: sticky header, uppercase 12px muted labels,
 *         60px hover rows, a 40px thumbnail with a one-line name and a muted second
 *         line, a tinted pill for the event type, right-aligned tabular prices, the
 *         change as "-LKR 550 (-5.5%)" once, a relative time with the exact time in
 *         its tooltip, a 40px aligned filter row, active filter chips, the Price
 *         Comparison pagination footer, and mobile cards with no horizontal scroll.
 *
 * THE DATA AND THE ORDERING ARE UNCHANGED. Every filter is applied to the rows the
 * route already returned, in the order it returned them; this file only changes how
 * they are presented.
 */

const EVENT_CHIPS = [
  { value: "", label: "All changes" },
  { value: "price_decrease", label: "Price drops" },
  { value: "price_increase", label: "Price increases" },
  { value: "sold_out", label: "Sold out" },
  { value: "back_in_stock", label: "Back in stock" },
  { value: "low_stock", label: "Low stock" },
  { value: "preorder_started", label: "Pre-order" },
  { value: "out_30_days", label: "Out 30+ days" },
  { value: "gone_30_days", label: "Gone 30+ days" },
];

const DATE_PRESETS = [
  { value: "24h", label: "24 h" },
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "custom", label: "Custom" },
];

/** The event pill: a subtle tint per type, never a red/amber/green price bar. */
const EVENT_TONE = {
  price_decrease: { color: "#86efac", background: "rgba(34,197,94,0.10)", borderColor: "rgba(34,197,94,0.28)" },
  price_increase: { color: "#fca5a5", background: "rgba(239,68,68,0.10)", borderColor: "rgba(239,68,68,0.28)" },
  sold_out: { color: "#fcd34d", background: "rgba(245,158,11,0.10)", borderColor: "rgba(245,158,11,0.28)" },
  back_in_stock: { color: "#67e8f9", background: "rgba(6,182,212,0.10)", borderColor: "rgba(6,182,212,0.28)" },
  low_stock: { color: "#fcd34d", background: "rgba(245,158,11,0.10)", borderColor: "rgba(245,158,11,0.28)" },
  preorder_started: { color: "#c4b5fd", background: "rgba(var(--accent-2-rgb),0.10)", borderColor: "rgba(var(--accent-2-rgb),0.28)" },
  out_30_days: { color: "#fca5a5", background: "rgba(239,68,68,0.10)", borderColor: "rgba(239,68,68,0.28)" },
  gone_30_days: { color: "#fca5a5", background: "rgba(239,68,68,0.10)", borderColor: "rgba(239,68,68,0.28)" },
  new: { color: "#c4b5fd", background: "rgba(var(--accent-2-rgb),0.10)", borderColor: "rgba(var(--accent-2-rgb),0.28)" },
};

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

/** The exact time in a tooltip, the relative time in the cell. */
let relativeFormatter = null;
function relativeTime(value) {
  if (!value) return "—";
  try {
    if (!relativeFormatter) {
      relativeFormatter = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
    }
    const then = new Date(value).getTime();
    if (!Number.isFinite(then)) return "—";
    const diffSec = Math.round((then - Date.now()) / 1000);
    const abs = Math.abs(diffSec);
    if (abs < 60) return relativeFormatter.format(Math.round(diffSec), "second");
    if (abs < 3600) return relativeFormatter.format(Math.round(diffSec / 60), "minute");
    if (abs < 86400) return relativeFormatter.format(Math.round(diffSec / 3600), "hour");
    return relativeFormatter.format(Math.round(diffSec / 86400), "day");
  } catch {
    return formatDateTime(value);
  }
}

/** The value a Change column shows: a stock transition or a price delta. */
function ChangeValue({ row, testId }) {
  if (STOCK_EVENT_TYPES.has(row.event_type)) {
    return (
      <span data-testid={testId}>
        {stockTransition(row.event_type, row.previous_stock, row.current_stock)}
      </span>
    );
  }
  if (STATUS_EVENT_TYPES.has(row.event_type)) {
    return <span data-testid={testId}>—</span>; // the After column already says it
  }
  if (row.change_lkr === null || row.change_lkr === undefined) return <>—</>;
  return <>{formatGap(row.change_lkr, row.change_pct)}</>;
}

function EventPill({ type }) {
  const tone = EVENT_TONE[type] || {};
  return (
    <span
      className="pi-tag"
      style={{
        fontSize: 11,
        fontWeight: 600,
        padding: "2px 8px",
        color: tone.color || "var(--text-secondary)",
        background: tone.background || "rgba(148,163,184,0.10)",
        borderColor: tone.borderColor || "rgba(148,163,184,0.28)",
        whiteSpace: "nowrap",
      }}
    >
      {eventLabel(type)}
    </span>
  );
}

/** A status change moved no price, so it shows none. */
function priceBefore(row) {
  if (STATUS_EVENT_TYPES.has(row.event_type)) return "—";
  return row.previous_value?.price !== undefined ? formatLkr(row.previous_value.price) : "—";
}

function priceAfter(row) {
  if (STOCK_EVENT_TYPES.has(row.event_type)) return stockLabel(row.current_stock) || "—";
  if (STATUS_EVENT_TYPES.has(row.event_type)) return statusEventText(row);
  return row.current_value?.price !== undefined ? formatLkr(row.current_value.price) : "—";
}

/** The 40px thumb + one-line name + muted store · size line. */
function ProductCell({ row, children = null }) {
  return (
    <div className="pi-product-cell">
      <ProductThumb name={row.title} url={row.image_url} size={40} />
      <div style={{ minWidth: 0 }}>
        <div className="pi-product-name" title={row.title}>
          {row.title || "Unknown product"}
        </div>
        <div className="pi-product-sub">
          {[row.store_domain, row.size_text].filter(Boolean).join(" · ") || "—"}
        </div>
        {children}
      </div>
    </div>
  );
}

function ActionButtons({ row }) {
  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      {row.source_url ? (
        <a
          href={row.source_url}
          target="_blank"
          rel="noreferrer"
          aria-label={`Open ${row.store_domain} in a new tab`}
          title="Open listing"
          style={{ color: "var(--text-secondary)", display: "inline-flex", padding: 4 }}
        >
          <ExternalLink size={13} />
        </a>
      ) : null}
      <button
        type="button"
        onClick={row.onHistory}
        aria-label={`Price history for ${row.title || "this product"}`}
        title="Price history"
        style={{
          border: 0,
          background: "transparent",
          color: "var(--text-secondary)",
          cursor: "pointer",
          padding: 4,
          display: "inline-flex",
        }}
      >
        <History size={13} />
      </button>
    </div>
  );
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
  const [storesOpen, setStoresOpen] = useState(false);

  // Only the latest click may fill the panel, and closing it cancels that too.
  const historyRequest = useRef(0);
  const historyPanel = useRef(null);

  async function openHistory(row) {
    const ticket = ++historyRequest.current;
    requestAnimationFrame(() => historyPanel.current?.scrollIntoView({ block: "nearest" }));
    setDetailLoading(true);
    setDetail({
      offer: { title: row.title, source_url: row.source_url },
      history: [],
    });
    try {
      const result = await getChanges({ offer_id: row.offer_id });
      const payload = result?.data ?? result;
      if (ticket !== historyRequest.current) return;
      setDetail({ ...payload, offer: payload.offer || { title: row.title } });
    } catch (failure) {
      if (ticket !== historyRequest.current) return;
      setDetail({ offer: { title: row.title }, history: [], error: failure.message });
    } finally {
      if (ticket === historyRequest.current) {
        setDetailLoading(false);
        requestAnimationFrame(() => historyPanel.current?.scrollIntoView({ block: "nearest" }));
      }
    }
  }

  function update(next) {
    setParams({ ...next, page: "1" });
  }

  // Memoised on the payload, so the filter memo below is not invalidated on every
  // render by a fresh `[]` literal.
  const rows = useMemo(() => data?.rows || [], [data]);
  const options = data?.filter_options || { events: [], stores: [], brands: [] };
  const preset = presetFrom(params);
  const event = params.get("event") || "";
  const store = params.get("store") || "";
  const brand = params.get("brand") || "";
  const q = params.get("q") || "";
  const priority = params.get("priority") || "";
  const theirStatus = params.get("theirStatus") || "";
  const hasFilters = ["event", "store", "brand", "from", "to", "matchedOnly", "q", "priority", "theirStatus"].some((key) =>
    params.get(key),
  );

  // The chip counts describe the whole window, not the current page, so a chip
  // always states how many events it would show.
  const counts = data?.event_counts || {};
  const smallSlices = data?.tracked_small_slices || [];
  const threshold = data?.small_slice_threshold ?? 50;
  const storeList = smallSlices.map((item) => `${item.domain} (${item.tracked_urls})`);
  // The hash is taken over this exact string, so it changes only when the stores or
  // the threshold change.
  const noticeContent = `${threshold}|${storeList.join(",")}`;
  const noticeSummary =
    smallSlices.length > 0
      ? `Price changes are only tracked for verified matches. ${smallSlices.length} store${
          smallSlices.length === 1 ? "" : "s"
        } track${smallSlices.length === 1 ? "s" : ""} fewer than ${threshold} URLs.`
      : null;

  // The same rows, filtered locally so a filter change never re-requests the table
  // and never reorders it. `q` and the brand/store selects are the URL's state.
  const visible = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return rows.filter((row) => {
      if (event && row.event_type !== event) return false;
      if (store && String(row.store_id) !== String(store)) return false;
      if (brand && String(row.brand_key || "") !== brand) return false;
      if (priority && row.priority !== priority) return false;
      if (theirStatus && row.their_status?.key !== theirStatus) return false;
      if (needle) {
        const haystack = String(row.search || `${row.title} ${row.store_domain}`).toLowerCase();
        if (!haystack.includes(needle)) return false;
      }
      return true;
    });
  }, [rows, event, store, brand, q, priority, theirStatus]);

  const first = ((data?.page || 1) - 1) * (data?.pageSize || 50) + 1;
  const activeChips = [];
  if (event) {
    const chip = EVENT_CHIPS.find((item) => item.value === event);
    activeChips.push({ key: "event", label: `Change: ${chip?.label || event}` });
  }
  if (store) {
    const match = (options.stores || []).find((item) => String(item.id || item) === String(store));
    activeChips.push({ key: "store", label: `Store: ${match?.domain || match || store}` });
  }
  if (brand) activeChips.push({ key: "brand", label: `Brand: ${brand}` });
  if (q) activeChips.push({ key: "q", label: `Search: "${q}"` });
  if (priority) activeChips.push({ key: "priority", label: `Priority: ${PRIORITY_LABELS[priority] || priority}` });
  if (theirStatus) {
    activeChips.push({ key: "theirStatus", label: `Their status: ${OFFER_STATUS_LABELS[theirStatus] || theirStatus}` });
  }

  if (loading && !data) {
    return skeleton || <div className="pi-muted" style={{ padding: 24 }}>Loading price changes…</div>;
  }
  if (error && !data) {
    return (
      <div role="alert" className="pi-notice pi-notice-error" style={{ marginTop: 16 }}>
        {error.message}{" "}
        <button type="button" className="pi-link-button" onClick={reload}>
          Retry
        </button>
      </div>
    );
  }

  return (
    <div data-testid="changes-tab">
      {noticeSummary ? (
        <div style={{ marginTop: 10 }} data-testid="changes-tracked-note">
          <ProductIntelNotice kind="tracked-slices" content={noticeContent}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "baseline" }}>
              <span>{noticeSummary}</span>
              <button
                type="button"
                onClick={() => setStoresOpen((value) => !value)}
                aria-expanded={storesOpen}
                className="pi-link-button"
                style={{ fontSize: 11, padding: 0 }}
              >
                {storesOpen ? "Hide stores" : "Show stores"}
              </button>
            </div>
            {storesOpen ? (
              <div style={{ marginTop: 4, opacity: 0.85 }}>{storeList.join(", ")}</div>
            ) : null}
          </ProductIntelNotice>
        </div>
      ) : null}

      <div className="pi-chip-row" style={{ marginTop: 14 }} role="group" aria-label="Filter by change type">
        {EVENT_CHIPS.map((chip) => (
          <button
            key={chip.value || "all"}
            type="button"
            className="pi-chip"
            aria-pressed={event === chip.value}
            onClick={() => update({ event: chip.value })}
            data-testid={`changes-chip-${chip.value || "all"}`}
          >
            {chip.label}
            <span className="pi-chip-count">
              {formatNumber(chip.value ? counts[chip.value] ?? 0 : data?.total ?? 0)}
            </span>
          </button>
        ))}
      </div>

      <div className="pi-filter-row" style={{ marginTop: 12 }}>
        <label className="pi-filter-field pi-filter-field-grow">
          <span className="pi-field-label">Search</span>
          <SearchInput
            value={q}
            onCommit={(next) => update({ q: next })}
            placeholder="Product or store"
            icon={<SearchIcon size={14} />}
          />
        </label>
        <label className="pi-filter-field">
          <span className="pi-field-label">Store</span>
          <select
            value={store}
            onChange={(event) => update({ store: event.target.value })}
            className="pi-control"
            aria-label="Store"
          >
            <option value="">All stores</option>
            {(options.stores || []).map((item) => {
              const value = typeof item === "string" ? item : item.id;
              const label = typeof item === "string" ? item : item.domain;
              return (
                <option key={value} value={value}>
                  {label}
                </option>
              );
            })}
          </select>
        </label>
        <label className="pi-filter-field">
          <span className="pi-field-label">Brand</span>
          <select
            value={brand}
            onChange={(evt) => update({ brand: evt.target.value })}
            className="pi-control"
            aria-label="Brand"
          >
            <option value="">All brands</option>
            {options.brands.map((item) => (
              <option key={item} value={item}>
                {item}
              </option>
            ))}
          </select>
        </label>
        <label className="pi-filter-field">
          <span className="pi-field-label">Priority</span>
          <select
            value={priority}
            onChange={(evt) => update({ priority: evt.target.value })}
            className="pi-control"
            aria-label="Priority"
          >
            <option value="">All priorities</option>
            {PRIORITY_ORDER.map((key) => (
              <option key={key} value={key}>
                {PRIORITY_LABELS[key]}
              </option>
            ))}
          </select>
        </label>
        <label className="pi-filter-field">
          <span className="pi-field-label">Their status</span>
          <select
            value={theirStatus}
            onChange={(evt) => update({ theirStatus: evt.target.value })}
            className="pi-control"
            aria-label="Their status"
          >
            <option value="">Any status</option>
            {Object.entries(OFFER_STATUS_LABELS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <div className="pi-filter-field">
          <span className="pi-field-label">Period</span>
          <div className="pi-chip-row" role="group" aria-label="Date range">
            {DATE_PRESETS.map((option) => (
              <button
                key={option.value}
                type="button"
                className="pi-segment"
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
        {hasFilters ? (
          <button
            type="button"
            className="pi-ghost-button"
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
                priority: "",
                theirStatus: "",
                page: "1",
              })
            }
          >
            <FilterIcon size={13} /> Clear all
            <span className="pi-chip-count">{activeChips.length}</span>
          </button>
        ) : null}
      </div>

      {preset === "custom" ? (
        <div className="pi-filter-row" style={{ marginTop: 12 }}>
          <label className="pi-filter-field">
            <span className="pi-field-label">From</span>
            <input
              type="date"
              value={params.get("from") || ""}
              onChange={(evt) => update({ from: evt.target.value, range: "custom" })}
              className="pi-control"
            />
          </label>
          <label className="pi-filter-field">
            <span className="pi-field-label">To</span>
            <input
              type="date"
              value={params.get("to") || ""}
              onChange={(evt) => update({ to: evt.target.value, range: "custom" })}
              className="pi-control"
            />
          </label>
        </div>
      ) : null}

      {activeChips.length > 0 ? (
        <div className="pi-active-filters" style={{ marginTop: 12 }} data-testid="changes-active-filters">
          {activeChips.map((chip) => (
            <span className="pi-active-chip" key={chip.key}>
              {chip.label}
              <button
                type="button"
                onClick={() => update({ [chip.key]: "" })}
                aria-label={`Remove filter ${chip.label}`}
                title="Remove"
              >
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {visible.length === 0 ? (
        <div className="pi-card" style={{ marginTop: 16, padding: 24, textAlign: "center" }} data-testid="changes-empty">
          <div style={{ color: "#fff", fontWeight: 600, fontSize: 13 }}>
            {hasFilters ? "No changes match these filters" : "No price changes yet"}
          </div>
          <p className="pi-muted" style={{ marginTop: 6 }}>
            A baseline is captured. Changes appear after the second complete scan of a store.
          </p>
          {hasFilters ? (
            <button
              type="button"
              className="pi-ghost-button"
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
                  priority: "",
                  theirStatus: "",
                  page: "1",
                })
              }
              style={{ marginTop: 12 }}
            >
              Clear all filters
            </button>
          ) : null}
        </div>
      ) : (
        <>
          <div className="pi-changes-table pi-table-wrap" style={{ marginTop: 14 }} data-testid="changes-table">
            <div className="pi-table-scroll">
              <table className="pi-table">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Change</th>
                    <th className="pi-num" style={{ textAlign: "right" }}>Before</th>
                    <th className="pi-num" style={{ textAlign: "right" }}>After</th>
                    <th style={{ textAlign: "right" }}>Difference</th>
                    <th>When</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {visible.map((row) => {
                    const stock = STOCK_EVENT_TYPES.has(row.event_type) || STATUS_EVENT_TYPES.has(row.event_type);
                    return (
                      <tr className="pi-row" key={row.id} data-testid={`change-row-${row.id}`}>
                        <td>
                          <ProductCell row={row}>
                            <div style={{ display: "flex", flexWrap: "wrap", gap: 4, marginTop: 4 }}>
                              <OfferStatusTag status={row.their_status} testId="their-status" />
                              <PriorityTag value={row.priority} testId="change-priority" />
                            </div>
                          </ProductCell>
                        </td>
                        <td>
                          <EventPill type={row.event_type} />
                        </td>
                        <td className="pi-num" style={{ textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                          {priceBefore(row)}
                        </td>
                        <td
                          className="pi-num"
                          style={{
                            textAlign: "right",
                            fontVariantNumeric: "tabular-nums",
                            color: stock ? "var(--text-secondary)" : "#fff",
                          }}
                        >
                          {priceAfter(row)}
                        </td>
                        <td style={{ textAlign: "right", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
                          <ChangeValue row={row} testId="stock-transition" />
                        </td>
                        <td
                          className="pi-small"
                          style={{ whiteSpace: "nowrap" }}
                          title={formatDateTime(row.observed_at)}
                        >
                          {relativeTime(row.observed_at)}
                        </td>
                        <td>
                          <ActionButtons row={{ ...row, onHistory: () => openHistory(row) }} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          <div className="pi-changes-cards" data-testid="changes-cards">
            {visible.map((row) => {
              return (
                <div key={row.id} className="pi-card" style={{ padding: 14 }}>
                  <ProductCell row={row} />
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginTop: 10 }}>
                    <EventPill type={row.event_type} />
                    <span className="pi-small" title={formatDateTime(row.observed_at)}>
                      {relativeTime(row.observed_at)}
                    </span>
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginTop: 10 }}>
                    <div>
                      <div className="pi-field-label">Before</div>
                      <div style={{ fontVariantNumeric: "tabular-nums" }}>
                        {priceBefore(row)}
                      </div>
                    </div>
                    <div>
                      <div className="pi-field-label">After</div>
                      <div style={{ fontVariantNumeric: "tabular-nums" }}>
                        {priceAfter(row)}
                      </div>
                    </div>
                  </div>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 10 }}>
                    <OfferStatusTag status={row.their_status} />
                    <PriorityTag value={row.priority} />
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 10 }}>
                    <ChangeValue row={row} testId="stock-transition-card" />
                    <ActionButtons row={{ ...row, onHistory: () => openHistory(row) }} />
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      <div className="pi-table-footer">
        <span className="pi-muted" data-testid="changes-range">
          Showing {visible.length === 0 ? 0 : first}–{visible.length === 0 ? 0 : first + visible.length - 1} of{" "}
          {formatNumber(visible.length === 0 ? 0 : data?.total ?? visible.length)}
        </span>
        {data && data.pages > 1 ? (
          <div className="pi-pagination">
            <button
              type="button"
              className="pi-page-button"
              disabled={data.page <= 1}
              onClick={() => setParams({ page: String(data.page - 1) })}
            >
              Previous
            </button>
            <span className="pi-muted" style={{ fontVariantNumeric: "tabular-nums" }}>
              Page {data.page} of {data.pages}
            </span>
            <button
              type="button"
              className="pi-page-button"
              disabled={data.page >= data.pages}
              onClick={() => setParams({ page: String(data.page + 1) })}
            >
              Next
            </button>
          </div>
        ) : null}
      </div>

      {detail ? (
        <div ref={historyPanel} className="pi-card" style={{ marginTop: 16, padding: 16 }} data-testid="changes-history">
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
            <div style={{ minWidth: 0 }}>
              <h2 style={{ fontSize: 14, fontWeight: 600, color: "#fff" }}>
                {detail.offer?.title || "Price history"}
              </h2>
              <div className="pi-small" style={{ marginTop: 3 }}>
                {detail.offer?.source_url ? (
                  <a
                    href={detail.offer.source_url}
                    target="_blank"
                    rel="noreferrer"
                    style={{ color: "var(--text-secondary)", display: "inline-flex", alignItems: "center", gap: 3 }}
                  >
                    Source <ExternalLink size={10} />
                  </a>
                ) : (
                  "Observed history"
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                historyRequest.current += 1;
                setDetail(null);
              }}
              aria-label="Close history"
              className="pi-icon-action"
            >
              <X size={13} />
            </button>
          </div>
          {detailLoading ? <div className="pi-muted" style={{ marginTop: 10 }}>Loading…</div> : null}
          {detail.error ? <div style={{ marginTop: 10, color: "#fca5a5", fontSize: 12 }}>{detail.error}</div> : null}
          {!detailLoading && !detail.error ? (
            <div style={{ marginTop: 10 }}>
              <PriceHistory offer={detail.offer} events={detail.history} />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

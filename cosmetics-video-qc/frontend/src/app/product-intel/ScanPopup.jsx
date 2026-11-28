"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ExternalLink, PlayCircle, RotateCw, Square, X } from "lucide-react";

import { useDialogBehaviour } from "@/app/competitors/useDialogBehaviour";
import {
  getEstimate,
  getScan,
  getStores,
  stopScan,
} from "@/lib/productIntel/api.js";
import {
  MODE_LABELS,
  STORE_STATUS,
} from "@/lib/productIntel/constants.js";
import {
  formatAge,
  formatDateTime,
  formatDuration,
  formatNumber,
} from "@/lib/productIntel/format.js";
import {
  progressPercent,
  scanIsActive,
  scanTotals,
  summariseScan,
} from "@/lib/productIntel/scanPlan.js";
import StopProductScanDialog from "./StopProductScanDialog";
import { PRIMARY_BUTTON_STYLE } from "./ProductIntelHeader";

const secondaryButton = {
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
  padding: "7px 11px",
  borderRadius: 8,
  border: "1px solid var(--border-subtle)",
  background: "transparent",
  color: "var(--text-secondary)",
  fontSize: 12,
  fontWeight: 600,
  cursor: "pointer",
};

const STATUS_TONE_CLASS = {
  green: "pi-tag-ok",
  amber: "pi-tag-warn",
  red: "pi-tag-bad",
};

/** A short status line for a store's own last scan. */
function lastScanLabel(latest) {
  if (!latest) return "Last scan —";
  return formatDateTime(latest.finished_at || latest.created_at);
}

/** Map a store row to the Scan popup's single status badge. */
function storeBadge(row, scanStore) {
  if (scanStore) {
    const status = String(scanStore.status || "");
    if (["queued", "running"].includes(status)) {
      return { label: status === "running" ? "Scanning" : "Queued", tone: status === "running" ? "amber" : "neutral" };
    }
  }
  const latest = row.latest;
  if (!latest) return { label: "Never scanned", tone: "neutral" };
  const status = String(latest.status || "");
  if (status === "complete") return { label: "Complete", tone: "green" };
  if (status === "partial") return { label: "Partial", tone: "amber" };
  if (status === "failed" || status === "blocked") {
    return { label: status === "failed" ? "Error" : "Blocked", tone: "red" };
  }
  if (status === "stopped") return { label: "Stopped", tone: "amber" };
  if (status === "running") return { label: "Scanning", tone: "amber" };
  if (status === "queued") return { label: "Queued", tone: "neutral" };
  return { label: STORE_STATUS[status] || status || "Not checked", tone: "neutral" };
}

export default function ScanPopup({ open, onClose, onStart, onComplete }) {
  const { panelRef, onOverlayClick } = useDialogBehaviour(open, onClose);
  const [stores, setStores] = useState([]);
  const [estimate, setEstimate] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [mode, setMode] = useState("full_catalogue");
  const [scope, setScope] = useState("full_catalogue");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [expandedError, setExpandedError] = useState(null);
  const [activeScanId, setActiveScanId] = useState(null);
  const [progress, setProgress] = useState(null);
  const [stopOpen, setStopOpen] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [stopError, setStopError] = useState(null);
  // 1.4: the filter row, with its own search, so a long store list stays usable.
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [storeResult, estimateResult] = await Promise.all([
        getStores(),
        getEstimate().catch(() => null),
      ]);
      const data = storeResult?.data ?? storeResult;
      setStores(data.stores || []);
      if (estimateResult?.stores) setEstimate(estimateResult);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    load();
    return undefined;
  }, [open, load]);

  // One poll drives both the badges and the progress panel, so the popup has a
  // single source of truth. It stops as soon as the scan is terminal.
  useEffect(() => {
    if (!activeScanId) return undefined;
    let alive = true;
    let timer = null;
    const tick = async () => {
      try {
        const data = await getScan(activeScanId);
        if (!alive) return;
        setProgress(data);
        if (!scanIsActive(data.scan, data.stores || [])) {
          setActiveScanId(null);
          onComplete?.(data);
          load();
          return;
        }
        timer = setTimeout(tick, 4000);
      } catch {
        if (alive) timer = setTimeout(tick, 6000);
      }
    };
    tick();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [activeScanId, onComplete, load]);

  // Pick up a scan already in progress when the popup opens, so a reopened
  // popup shows the live state instead of a stale "never scanned" row.
  useEffect(() => {
    if (!open || activeScanId) return;
    const running = stores.find((row) => ["running", "queued"].includes(String(row.latest?.status || "")));
    if (running?.latest?.id) setActiveScanId(String(running.latest.id));
  }, [open, stores, activeScanId]);

  const ownStore = useMemo(() => stores.find((store) => store.is_own), [stores]);
  const competitors = useMemo(() => stores.filter((store) => !store.is_own), [stores]);
  // 1.4: All / Needs attention / Never scanned / Running, then the search box.
  // The filtered list is what the rows render, so a filter can never claim a
  // store the list does not show.
  const visibleCompetitors = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return competitors.filter((store) => {
      if (needle && !String(store.domain || "").toLowerCase().includes(needle)) return false;
      const status = String(store.latest?.status || "");
      if (filter === "attention") return ["failed", "partial"].includes(status);
      if (filter === "never") return !store.latest;
      if (filter === "running") return ["running", "queued"].includes(status);
      return true;
    });
  }, [competitors, filter, query]);
  // 1.4 summary strip and filter, computed from the same rows the list renders.
  const completeCount = useMemo(
    () =>
      competitors.filter((store) => String(store.latest?.status || "") === "complete").length,
    [competitors],
  );
  const attentionCount = useMemo(
    () =>
      competitors.filter(
        (store) =>
          !store.latest || ["failed", "partial"].includes(String(store.latest?.status || "")),
      ).length,
    [competitors],
  );
  const oldestScanLabel = useMemo(() => {
    const finished = competitors
      .map((store) => store.latest?.finished_at || store.latest?.created_at)
      .filter(Boolean)
      .sort();
    if (!finished.length) return "never";
    return formatAge(finished[0]) ? `${formatAge(finished[0])} ago` : "never";
  }, [competitors]);
  const enabled = useMemo(
    () => stores.filter((store) => store.is_enabled !== false),
    [stores],
  );

  const progressById = useMemo(() => {
    const map = {};
    for (const row of progress?.stores || []) map[String(row.store_id)] = row;
    return map;
  }, [progress]);

  const totals = scanTotals(progress?.stores || []);
  const percent = progressPercent(progress?.stores || []);
  const summary = progress ? summariseScan(progress.scan, progress.stores || []) : null;
  const running = activeScanId && scanIsActive(progress?.scan, progress?.stores || []);

  const failedStores = useMemo(
    () =>
      competitors.filter((store) =>
        ["partial", "failed", "blocked"].includes(String(store.latest?.status || "")),
      ),
    [competitors],
  );

  const longSelected = stores.filter((store) => {
    if (!selected.has(String(store.id))) return false;
    const measured = Number(store?.latest?.duration_sec || store?.estimate?.duration_sec || 0);
    return measured >= 600;
  });

  const trackedNotes = useMemo(
    () =>
      competitors
        .filter((store) => Number(store.tracked_urls || 0) > 0)
        .map((store) => `${store.domain} (${formatNumber(store.tracked_urls)} URLs)`),
    [competitors],
  );

  if (!open || typeof document === "undefined") return null;

  function toggle(id) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function start(storeIds) {
    if (!storeIds.length) return;
    setBusy(true);
    setError(null);
    try {
      const result = await onStart({
        storeIds,
        mode,
        scope: mode === "tracked" ? "tracked" : scope,
      });
      setActiveScanId(result?.scan?.id || null);
      setProgress(null);
      load();
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  async function confirmStop() {
    if (!activeScanId) return;
    setStopping(true);
    setStopError(null);
    try {
      await stopScan(activeScanId);
      setStopOpen(false);
      const data = await getScan(activeScanId).catch(() => null);
      if (data) setProgress(data);
      load();
    } catch (failure) {
      setStopError(failure.message);
    } finally {
      setStopping(false);
    }
  }

  function storeRow(store) {
    const id = String(store.id);
    const scanStore = progressById[id];
    const badge = storeBadge(store, scanStore);
    const tracked = Number(store.tracked_urls || 0);
    const rowMode = scanStore?.mode === "tracked" ? "Tracked" : "Full catalogue";
    const errors = store.errors || [];
    return (
      <div key={id} className="pi-scan-row" data-testid={`scan-row-${store.domain}`}>
        <input
          type="checkbox"
          checked={selected.has(id)}
          onChange={() => toggle(id)}
          aria-label={`Select ${store.domain}`}
          style={{ marginTop: 2 }}
        />
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span style={{ color: "#fff", fontWeight: 600, fontSize: 13 }}>{store.domain}</span>
            <span className={`pi-tag ${STATUS_TONE_CLASS[badge.tone] || ""}`}>{badge.label}</span>
            {scanStore?.status === "running" ? (
              <span className="pi-small" style={{ color: "var(--text-secondary)" }}>
                {formatNumber(scanStore.records_read || 0)} read
              </span>
            ) : null}
          </div>
          <div className="pi-small" style={{ marginTop: 3, display: "flex", gap: 10, flexWrap: "wrap" }}>
            <span>{lastScanLabel(store.latest)}</span>
            <span>{rowMode}</span>
            <span>{store.products != null ? `${formatNumber(store.products)} products` : "no products yet"}</span>
            {tracked > 0 ? (
              <span>
                {formatNumber(tracked)} tracked URLs · tracked from verified matches only
              </span>
            ) : null}
          </div>
          {errors.length > 0 ? (
            <div style={{ marginTop: 4 }}>
              <button
                type="button"
                className="pi-link-button"
                aria-expanded={expandedError === id}
                onClick={() => setExpandedError(expandedError === id ? null : id)}
              >
                {errors.length} error{errors.length === 1 ? "" : "s"}
                <ChevronDown size={11} style={{ verticalAlign: -1, transform: expandedError === id ? "rotate(180deg)" : undefined }} />
              </button>
              {expandedError === id ? (
                <ul style={{ margin: "6px 0 0", paddingLeft: 16, fontSize: 11, color: "#fca5a5", lineHeight: 1.6 }}>
                  {errors.slice(0, 6).map((item, index) => (
                    <li key={index}>{typeof item === "string" ? item : item.message || item.error || JSON.stringify(item)}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center", justifyContent: "flex-end" }}>
          {["running", "queued"].includes(String(scanStore?.status || "")) ? (
            <span className="pi-small">
              {scanStore.status === "running" ? `${formatNumber(scanStore.records_read || 0)} read` : "Waiting"}
            </span>
          ) : null}
          <button
            type="button"
            className="pi-link-button"
            onClick={() => start([id])}
            disabled={busy || Boolean(scanStore && ["running", "queued"].includes(String(scanStore.status)))}
            aria-label={`Scan ${store.domain} now`}
          >
            <RotateCw size={11} style={{ verticalAlign: -1 }} /> Scan
          </button>
        </div>
      </div>
    );
  }

  const recent = stores
    .map((store) => store.latest)
    .filter(Boolean)
    .sort((left, right) =>
      String(right.finished_at || right.created_at).localeCompare(
        String(left.finished_at || left.created_at),
      ),
    )
    .slice(0, 10);

  return createPortal(
    <>
      <div
        onClick={onOverlayClick}
        className="pi-scan-overlay"
        style={{
          position: "fixed",
          inset: 0,
          zIndex: 210,
          background: "rgba(0,0,0,0.66)",
          backdropFilter: "blur(2px)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          padding: 16,
        }}
      >
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="product-scan-title"
          tabIndex={-1}
          className="pi-shell pi-scan-popup"
          style={{
            width: "min(880px, 100%)",
            maxHeight: "calc(100vh - 40px)",
            overflowY: "auto",
            background: "rgba(11,14,20,0.99)",
            border: "1px solid var(--border-subtle)",
            borderRadius: 16,
            boxShadow: "0 24px 60px rgba(0,0,0,0.58)",
            padding: 20,
          }}
          data-testid="product-scan-dialog"
        >
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
            <div>
              <h2 id="product-scan-title" style={{ fontSize: 18, fontWeight: 700, color: "#fff" }}>
                Scan stores
              </h2>
              <p style={{ marginTop: 4, fontSize: 12, color: "var(--text-secondary)" }}>
                Free extraction only. Nothing starts until you press Scan.
              </p>
            </div>
            <button type="button" onClick={onClose} aria-label="Close" style={{ ...secondaryButton, padding: 7 }}>
              <X size={14} />
            </button>
          </div>

          {/* 1.4: the summary strip the spec asks for, counted from the same
              store rows the list renders so the two can never disagree. */}
          <div
            className="pi-chip-row"
            style={{ marginTop: 12, gap: 6 }}
            data-testid="scan-summary"
          >
            <span className="pi-tag">{competitors.length} competitors</span>
            <span className="pi-tag pi-tag-ok">{completeCount} complete</span>
            {attentionCount > 0 ? (
              <span className="pi-tag pi-tag-warn">{attentionCount} need attention</span>
            ) : null}
            <span className="pi-tag">
              oldest scan {oldestScanLabel}
            </span>
          </div>

          {running ? (
            <div className="pi-card" style={{ marginTop: 14, padding: 12 }} data-testid="scan-progress">
              <div style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 12 }}>
                <span>
                  {totals.finished} of {totals.total} stores finished
                </span>
                <span className="pi-num">{percent}%</span>
              </div>
              <div style={{ marginTop: 8, height: 8, borderRadius: 999, background: "rgba(255,255,255,0.06)", overflow: "hidden" }}>
                <div style={{ width: `${percent}%`, height: "100%", background: "linear-gradient(90deg,#06b6d4,#a855f7)" }} />
              </div>
              <div style={{ marginTop: 8, fontSize: 12, color: "var(--text-secondary)" }}>{summary?.text}</div>
            </div>
          ) : null}

          {summary && !running ? (
            <div className="pi-notice pi-notice-info" style={{ marginTop: 12 }} role="status">
              {summary.text}
            </div>
          ) : null}

          <section style={{ marginTop: 16 }}>
            <div className="pi-label">Our catalogue</div>
            {ownStore ? (
              <div
                className="pi-card pi-own-row"
                style={{ marginTop: 6, padding: "10px 12px" }}
                data-testid="scan-own-row"
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "baseline", gap: 6, flexWrap: "wrap" }}>
                    <span style={{ color: "#fff", fontWeight: 600, fontSize: 13 }}>
                      {ownStore.domain}
                    </span>
                    <span className="pi-small">our store</span>
                  </div>
                  <div className="pi-small" style={{ marginTop: 2 }}>
                    {ownStore.latest
                      ? formatDateTime(ownStore.latest.finished_at || ownStore.latest.created_at)
                      : "Never scanned"}
                    {ownStore.products != null
                      ? ` · ${formatNumber(ownStore.products)} products`
                      : ""}
                  </div>
                </div>
                <button
                  type="button"
                  className="pi-link-button"
                  onClick={() => start([String(ownStore.id)])}
                  disabled={busy}
                  aria-label={`Scan ${ownStore.domain} now`}
                >
                  <RotateCw size={11} style={{ verticalAlign: -1 }} /> Scan
                </button>
              </div>
            ) : (
              <div className="pi-small" style={{ marginTop: 4 }}>Our own store is not configured.</div>
            )}
          </section>

          <section style={{ marginTop: 16 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
              <div className="pi-label">Competitors ({selected.size} selected)</div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="pi-link-button"
                  onClick={() =>
                    setSelected(
                      enabled.filter((store) => !store.is_own).every((store) => selected.has(String(store.id)))
                        ? new Set()
                        : new Set(enabled.filter((store) => !store.is_own).map((store) => String(store.id))),
                    )
                  }
                >
                  Select all
                </button>
                <button type="button" className="pi-link-button" onClick={() => setSelected(new Set())}>
                  Clear
                </button>
              </div>
            </div>

            {/* 1.4 filter row: a segmented control plus a small search box. */}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginTop: 8 }}>
              <div className="pi-chip-row" role="group" aria-label="Show stores">
                {[
                  ["all", "All"],
                  ["attention", "Needs attention"],
                  ["never", "Never scanned"],
                  ["running", "Running"],
                ].map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className="pi-chip"
                    aria-pressed={filter === value}
                    onClick={() => setFilter(value)}
                    data-testid={`scan-filter-${value}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Find a store"
                aria-label="Find a store"
                className="pi-control"
                style={{ padding: "6px 9px", fontSize: 12, maxWidth: 190 }}
              />
            </div>

            <div className="pi-scan-list" style={{ marginTop: 8 }}>
              {loading && stores.length === 0 ? (
                <div className="pi-small" style={{ padding: 16 }}>Loading stores…</div>
              ) : null}
              {!loading && visibleCompetitors.length === 0 ? (
                <div className="pi-small" style={{ padding: 16 }} data-testid="scan-list-empty">
                  No store matches this filter.
                </div>
              ) : null}
              {visibleCompetitors.map(storeRow)}
            </div>
          </section>

          <section style={{ marginTop: 14, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <div className="pi-chip-row" role="group" aria-label="Scan mode">
              {Object.entries(MODE_LABELS).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className="pi-chip"
                  aria-pressed={mode === value}
                  onClick={() => setMode(value)}
                >
                  {label}
                </button>
              ))}
            </div>
            {mode !== "tracked" && estimate?.stores?.find((store) => store.domain === "watsans.lk")?.brand_scope_available ? (
              <div className="pi-chip-row" role="group" aria-label="Watsons scope">
                <button
                  type="button"
                  className="pi-chip"
                  aria-pressed={scope === "brand_scoped"}
                  onClick={() => setScope("brand_scoped")}
                >
                  Our brands only
                </button>
                <button
                  type="button"
                  className="pi-chip"
                  aria-pressed={scope === "full_catalogue"}
                  onClick={() => setScope("full_catalogue")}
                >
                  All brands
                </button>
              </div>
            ) : null}
          </section>

          {trackedNotes.length > 0 ? (
            <div className="pi-small" style={{ marginTop: 8 }}>
              Tracked refresh reads {trackedNotes.join(", ")} — tracked from verified matches only.
            </div>
          ) : null}

          {longSelected.length > 0 ? (
            <div className="pi-notice pi-notice-warn" style={{ marginTop: 10 }} role="note">
              This is a long scan: {longSelected.map((store) => `${store.domain} (${formatDuration(Number(store.latest?.duration_sec || store.estimate?.duration_sec || 0))})`).join(", ")}.
              A full watsans scan takes about 77 minutes.
            </div>
          ) : null}

          {failedStores.length > 0 ? (
            <div className="pi-small" style={{ marginTop: 8 }}>
              Rescan only the failed or partial stores:{" "}
              <button
                type="button"
                className="pi-link-button"
                onClick={() => start(failedStores.map((store) => String(store.id)))}
                disabled={busy}
              >
                Rescan {failedStores.length}
              </button>
            </div>
          ) : null}

          {error ? (
            <div className="pi-notice pi-notice-error" style={{ marginTop: 10 }} role="alert">
              {error}
            </div>
          ) : null}

          {/* 1.4: the footer sticks to the bottom of the scrolling panel, so the
              primary action is always reachable while the store list scrolls. */}
          <div
            data-testid="scan-footer"
            style={{
              position: "sticky",
              bottom: 0,
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 8,
              marginTop: 16,
              paddingTop: 12,
              paddingBottom: 4,
              flexWrap: "wrap",
              background: "linear-gradient(to top, rgba(11,14,20,0.99) 70%, rgba(11,14,20,0))",
            }}
          >
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" onClick={() => start([...selected])} disabled={busy || selected.size === 0} style={{ ...PRIMARY_BUTTON_STYLE, opacity: busy || selected.size === 0 ? 0.55 : 1 }} data-testid="product-scan-start">
                <PlayCircle size={15} /> {busy ? "Starting…" : `Scan selected (${selected.size})`}
              </button>
              <button
                type="button"
                onClick={() => start(competitors.map((store) => String(store.id)))}
                disabled={busy || competitors.length === 0}
                style={secondaryButton}
              >
                Scan all
              </button>
            </div>
            <div style={{ display: "flex", gap: 8 }}>
              {running ? (
                <button
                  type="button"
                  onClick={() => setStopOpen(true)}
                  style={{ ...secondaryButton, borderColor: "rgba(245,158,11,0.4)", color: "#fcd34d" }}
                >
                  <Square size={11} /> Stop
                </button>
              ) : null}
              <button type="button" onClick={onClose} style={secondaryButton}>
                {running ? "Close" : "Done"}
              </button>
            </div>
          </div>

          <section style={{ marginTop: 18 }}>
            <div className="pi-label">Recent scans (last 10)</div>
            <div style={{ marginTop: 6 }}>
              {recent.length === 0 ? (
                <div className="pi-small">No scans yet.</div>
              ) : (
                recent.map((latest) => (
                  <div key={`${latest.id}-${latest.finished_at}`} className="pi-small" style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "5px 0", borderBottom: "1px solid rgba(148,163,184,0.08)" }}>
                    <span>{formatDateTime(latest.finished_at || latest.created_at)}</span>
                    <span>{MODE_LABELS[latest.mode] || latest.mode || "Full catalogue"}</span>
                    <span>{STORE_STATUS[latest.status] || latest.status}</span>
                  </div>
                ))
              )}
            </div>
          </section>

          <div className="pi-small" style={{ marginTop: 12 }}>
            Closing leaves the worker running; results appear as each store finishes.
            <a
              href="/product-intel?tab=changes"
              onClick={(event) => { event.preventDefault(); onClose(); }}
              style={{ marginLeft: 6, color: "var(--accent)", display: "inline-flex", alignItems: "center", gap: 3 }}
            >
              See price changes <ExternalLink size={10} />
            </a>
          </div>
          {longSelected.length === 0 && estimate?.first_scan ? (
            <div className="pi-small" style={{ marginTop: 6 }}>Estimates come from test runs, not yet measured here.</div>
          ) : null}
        </div>
      </div>

      <StopProductScanDialog
        open={stopOpen}
        busy={stopping}
        error={stopError}
        onCancel={() => setStopOpen(false)}
        onConfirm={confirmStop}
      />
    </>,
    document.body,
  );
}

"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  ExternalLink,
  Minus,
  PlayCircle,
  RotateCw,
  Search as SearchIcon,
  Square,
  X,
  XCircle,
} from "lucide-react";

import { useDialogBehaviour } from "@/app/competitors/useDialogBehaviour";
import {
  getEstimate,
  getScan,
  getStores,
  stopScan,
  unwrapCached,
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
  estimateTrackedStore,
  scanIsActive,
  summariseScan,
} from "@/lib/productIntel/scanPlan.js";
import { fallbackScanIdFromStores } from "@/lib/productIntel/liveScan.js";
import { cooldownOfStore, cooldownSkipMessage, splitCoolingStores } from "@/lib/productIntel/rateLimit.js";
import { countLabel } from "@/lib/productIntel/scanUi.js";
import { slowScanCopy, slowStoreInScan } from "@/lib/productIntel/slowScan.js";
import { footerStateFor } from "./scanPopupHelpers";
import ScanProgressCard from "./ScanProgressCard";
import ScanStoreNotice from "./ScanStoreNotice";
import ReferenceOnlyTag from "../components/ReferenceOnlyTag";
import StopProductScanDialog from "./StopProductScanDialog";
import useNow from "./useNow";
import WatsansSlowScanDialog from "./WatsansSlowScanDialog";

/**
 * CHECKPOINT 13 D15.8: the Scan popup, rebuilt to the spec.
 *
 * Defects the owner saw on the real app, and the fix for each:
 *
 *   native white checkboxes      -> `.pi-checkbox`, a real button with
 *                                   aria-checked and the app's own styling
 *   transparent sticky footer    -> opaque footer with a top border, and the body
 *                                   carries bottom padding so no row hides under it
 *   "oldest scan 2d ago ago"     -> `formatAge` already returns "2d ago"; the old
 *                                   code appended " ago" a second time
 *   a large text "Scan" per row  -> ONE 28px icon button with a tooltip and an
 *                                   aria-label, plus a Stop icon on a running row
 *   crowded header / duplicate   -> one close control (the header X); the footer
 *   "Done" and an X                 offers only "Close" while a scan runs
 *   56px rows, hover and focus   -> `.pi-scan-row` is an exact 56px minimum with a
 *                                   hover tint, a focus ring and a selected state
 *
 * Every safeguard is kept: the domain lock, stop, the queued-with-no-worker
 * message, the estimated duration per store and the tracked-URL note. The old
 * inline long-scan sentence was replaced by the watsans confirmation popup
 * (CHECKPOINT 17), so there is one warning, not two.
 */
const secondaryButton = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 6,
  height: 34,
  padding: "0 12px",
  borderRadius: 8,
  border: "1px solid var(--border-subtle)",
  background: "transparent",
  color: "var(--text-secondary)",
  fontSize: 12,
  fontWeight: 600,
  cursor: "pointer",
  whiteSpace: "nowrap",
};

const STATUS_TONE_CLASS = {
  green: "pi-tag-ok",
  amber: "pi-tag-warn",
  red: "pi-tag-bad",
};

/** A short status line for a store's own last scan. */
function lastScanLabel(latest) {
  if (!latest) return "Never scanned";
  const when = latest.finished_at || latest.created_at;
  return formatAge(when);
}

/** Map a store row to the Scan popup's single status badge. */
function storeBadge(row, scanStore, now = Date.now(), stopRequested = false) {
  const cooldown = cooldownOfStore(row);
  if (cooldown && cooldown.until > now) {
    return { label: "Rate limited", tone: "amber" };
  }
  if (scanStore) {
    const status = String(scanStore.status || "");
    if (["queued", "running"].includes(status)) {
      if (stopRequested && status === "running") {
        return { label: "Stopping…", tone: "amber" };
      }
      return {
        label: status === "running" ? "Scanning" : "Queued",
        tone: status === "running" ? "amber" : "neutral",
      };
    }
    if (status === "stopped" || (status === "partial" && String(scanStore.error_class || "") === "stopped")) {
      return { label: "Stopped", tone: "amber" };
    }
  }
  const latest = row.latest;
  if (!latest) return { label: "Never scanned", tone: "neutral" };
  const status = String(latest.status || "");
  if (status === "complete") return { label: "Complete", tone: "green" };
  if (status === "partial" && String(latest.error_class || "") === "stopped") {
    return { label: "Stopped", tone: "amber" };
  }
  if (status === "partial") return { label: "Partial", tone: "amber" };
  if (status === "failed" || status === "blocked") {
    return { label: status === "failed" ? "Error" : "Blocked", tone: "red" };
  }
  if (status === "stopped") return { label: "Stopped", tone: "amber" };
  if (status === "running") return { label: "Scanning", tone: "amber" };
  if (status === "queued") return { label: "Queued", tone: "neutral" };
  return { label: STORE_STATUS[status] || status || "Not checked", tone: "neutral" };
}

function BadgeIcon({ badge }) {
  if (badge.tone === "green") return <CheckCircle2 size={11} aria-hidden="true" />;
  if (badge.tone === "red") return <XCircle size={11} aria-hidden="true" />;
  if (badge.tone === "amber") {
    if (badge.label === "Rate limited") return <Clock size={11} aria-hidden="true" />;
    return <AlertTriangle size={11} aria-hidden="true" />;
  }
  if (badge.label === "Queued") return <Clock size={11} aria-hidden="true" />;
  return <Minus size={11} aria-hidden="true" />;
}

/** The custom checkbox. A button, not a native input, so the style is ours. */
function Checkbox({ checked, onToggle, label, testId, disabled = false }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      data-testid={testId}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        if (!disabled) onToggle();
      }}
      className="pi-checkbox"
    >
      {checked ? <Check size={12} strokeWidth={3} /> : null}
    </button>
  );
}

export default function ScanPopup({
  open,
  onClose,
  onStart,
  onComplete,
  onScanUpdate,
  liveScanId = null,
}) {
  const { panelRef, onOverlayClick } = useDialogBehaviour(open, onClose);
  const [stores, setStores] = useState([]);
  const [estimate, setEstimate] = useState(null);
  const [selected, setSelected] = useState(new Set());
  const [mode, setMode] = useState("full_catalogue");
  const [scope, setScope] = useState("full_catalogue");
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [activeScanId, setActiveScanId] = useState(null);
  const [progress, setProgress] = useState(null);
  // PART B: a live parent scan the page handed over, or one we found ourselves.
  // Once the poll proves it terminal it is dismissed, so the prop cannot attach
  // the popup to it again before the page's cached store list refreshes.
  const dismissedScanRef = useRef(null);
  const [stopOpen, setStopOpen] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [stopError, setStopError] = useState(null);
  // CHECKPOINT 17: a scan that includes watsans.lk asks first. The request is
  // captured here, so Continue sends exactly what Cancel would have discarded.
  const [pendingSlowStart, setPendingSlowStart] = useState(null);
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [cooldownNotice, setCooldownNotice] = useState(null);
  const now = useNow(1000);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [storeResult, estimateResult] = await Promise.all([
        getStores(),
        getEstimate().catch(() => null),
      ]);
      // `getStores` is cached, so it returns the cache envelope.
      const data = unwrapCached(storeResult) || {};
      setStores(data.stores || []);
      const estimatePayload = unwrapCached(estimateResult);
      if (estimatePayload?.stores) setEstimate(estimatePayload);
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
          dismissedScanRef.current = String(activeScanId);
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

  // PART B: attach to the LIVE parent scan, from the same source of truth as the
  // page. The old lookup only read each store's `latest`, and `latest` is the
  // NEWEST store-scan row — an older queued parent hidden behind a newer Partial
  // row was never found, so Stop never rendered.
  //
  // 1. the parent scan id the page derived from product_intel_scans (queued or
  //    running) wins;
  // 2. otherwise the old per-store lookup, corrected to use `scan_id` (the
  //    parent) rather than the store row's own `id`;
  // 3. a scan the poll has proved terminal stays dismissed.
  useEffect(() => {
    if (!open) return;
    const preferred = liveScanId ? String(liveScanId) : null;
    if (preferred && preferred !== dismissedScanRef.current) {
      if (preferred !== activeScanId) setActiveScanId(preferred);
      return;
    }
    if (activeScanId) return;
    const fallbackId = fallbackScanIdFromStores(stores);
    if (fallbackId && fallbackId !== dismissedScanRef.current) {
      setActiveScanId(fallbackId);
    }
  }, [open, liveScanId, stores, activeScanId]);

  const estimateById = useMemo(
    () =>
      Object.fromEntries(
        (estimate?.stores || []).map((row) => [String(row.id), row]),
      ),
    [estimate],
  );
  const ownStore = useMemo(() => stores.find((store) => store.is_own), [stores]);
  // A store the app cannot read ("Needs setup") cannot be scanned, so it is not
  // listed or counted here. It stays saved in Settings, which says why.
  const competitors = useMemo(
    () => stores.filter((store) => !store.is_own && store.needs_setup !== true),
    [stores],
  );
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

  const completeCount = useMemo(
    () => competitors.filter((store) => String(store.latest?.status || "") === "complete").length,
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
  // D15.8: `formatAge` ALREADY ends in "ago". The old expression appended it a
  // second time, which the owner saw as "oldest scan 2d ago ago".
  const oldestScanLabel = useMemo(() => {
    const finished = competitors
      .map((store) => store.latest?.finished_at || store.latest?.created_at)
      .filter(Boolean)
      .sort();
    if (!finished.length) return "never";
    return formatAge(finished[0]);
  }, [competitors]);

  const enabledCompetitors = useMemo(
    () => competitors.filter((store) => store.is_enabled !== false),
    [competitors],
  );

  // The progress payload must belong to the scan we attached to, so the rows in
  // this popup can never mix one scan's states with another's.
  const progressMatches = Boolean(
    progress?.scan?.id && activeScanId && String(progress.scan.id) === String(activeScanId),
  );
  const liveProgress = progressMatches ? progress : null;

  const progressById = useMemo(() => {
    const map = {};
    for (const row of liveProgress?.stores || []) map[String(row.store_id)] = row;
    return map;
  }, [liveProgress]);

  const summary = liveProgress
    ? summariseScan(liveProgress.scan, liveProgress.stores || [])
    : null;
  // A known live parent id is enough for Stop to render: immediately, before the
  // first poll lands, and for a stuck parent whose store rows are all terminal
  // (the parent scan row itself is still queued/running).
  const running =
    Boolean(activeScanId) &&
    (!progressMatches || scanIsActive(progress?.scan, progress?.stores || []));
  const stopRequested = Boolean(running && liveProgress?.scan?.stop_requested_at);

  const failedStores = useMemo(
    () =>
      competitors.filter((store) =>
        ["partial", "failed", "blocked"].includes(String(store.latest?.status || "")),
      ),
    [competitors],
  );
  const footerState = useMemo(
    () =>
      footerStateFor({
        running,
        stopRequested,
        stopping,
        busy,
        selectedCount: selected.size,
        competitorCount: competitors.length,
        failedCount: failedStores.length,
      }),
    [running, stopRequested, stopping, busy, selected.size, competitors.length, failedStores.length],
  );

  // The watsans confirmation is shown for every start path, so it is attached
  // to the ONE request function rather than to each button. Continue sends the
  // request captured when the popup opened; Cancel discards it and starts
  // nothing. The per-store duration stays visible in each row.
  const slowCopy = pendingSlowStart
    ? slowScanCopy({ mode: pendingSlowStart.mode, store: pendingSlowStart.store })
    : null;

  const trackedStores = useMemo(
    () =>
      competitors
        .filter((store) => Number(store.tracked_urls || 0) > 0)
        .map((store) => ({ domain: store.domain, count: Number(store.tracked_urls || 0) })),
    [competitors],
  );

  const allSelected =
    enabledCompetitors.length > 0 &&
    enabledCompetitors.every((store) => selected.has(String(store.id)));

  if (!open || typeof document === "undefined") return null;

  function toggle(id) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  /**
   * The ONE entry point for every start path: a row refresh, our own catalogue,
   * "Scan selected", "Scan all" and "Rescan failed or partial". If watsans.lk is
   * in the set, the confirmation opens and NOTHING is sent until Continue. The
   * captured mode/scope mean Continue sends exactly the same request.
   */
  function requestStart(storeIds) {
    const wanted = (storeIds || []).map(String);
    if (!wanted.length) return;
    const { ready, skipped } = splitCoolingStores(stores, wanted, now);
    setCooldownNotice(skipped.length ? cooldownSkipMessage(skipped, now) : null);
    if (!ready.length) return;
    const request = { storeIds: ready, mode, scope };
    const slowStore = slowStoreInScan(stores, wanted);
    if (slowStore) {
      setPendingSlowStart({ ...request, store: slowStore });
      return;
    }
    start(request);
  }

  function confirmSlowStart() {
    const request = pendingSlowStart;
    setPendingSlowStart(null);
    if (request) start(request);
  }

  async function start(request) {
    if (!request?.storeIds?.length) return;
    setBusy(true);
    setError(null);
    try {
      const result = await onStart({
        storeIds: request.storeIds,
        mode: request.mode,
        scope: request.mode === "tracked" ? "tracked" : request.scope,
      });
      dismissedScanRef.current = null;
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
      if (data) {
        setProgress(data);
        // A stuck parent with no live rows is finalised by the stop, so close it
        // here instead of waiting for the next poll to prove it.
        if (!scanIsActive(data.scan, data.stores || [])) {
          dismissedScanRef.current = String(activeScanId);
          setActiveScanId(null);
          onComplete?.(data);
        } else {
          onScanUpdate?.(data);
        }
      }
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
    const badge = storeBadge(store, scanStore, now, stopRequested);
    const tracked = Number(store.tracked_urls || 0);
    const rowMode = scanStore?.mode === "tracked" ? "Tracked" : "Full catalogue";
    const noticeRow =
      scanStore?.error_class || (scanStore?.errors || []).length ? scanStore : store.latest;
    // The per-store duration stays visible after the old inline long-scan notice
    // was removed. In tracked mode it is the measured tracked estimate, never the
    // full-scan figure.
    const trackedEstimate = mode === "tracked" ? estimateTrackedStore(store) : null;
    const planned = estimateById[id]?.estimate || store.estimate || null;
    const plannedSec = Number(planned?.duration_sec);
    const isShopify = String(store.extraction_route || "").startsWith("shopify_feed");
    const estimateSec = trackedEstimate
      ? trackedEstimate.duration_sec
      : Number(
          (isShopify && Number.isFinite(plannedSec) && plannedSec > 0
            ? plannedSec
            : store.latest?.duration_sec || plannedSec || 0),
        );
    const rowRunning = ["running", "queued"].includes(String(scanStore?.status || ""));
    const isQueuedOnly = String(scanStore?.status || "") === "queued" && !Number(scanStore?.records_read || 0);
    const isSelected = selected.has(id);
    // A store still waiting for platform detection (or a custom site with no product
    // prefix) cannot be scanned yet: it is listed with a note and cannot be ticked.
    const needsSetup = store.needs_setup === true;
    const switchedOff = !needsSetup && store.is_enabled === false;
    const countText = countLabel({ latest: store.latest, lastComplete: store.last_complete });
    const hideQueuedZero = isQueuedOnly && /^0\b/i.test(countText);
    return (
      <div
        key={id}
        className="pi-scan-row"
        data-selected={isSelected ? "true" : "false"}
        data-disabled={running ? "true" : "false"}
        data-testid={`scan-row-${store.domain}`}
        title={needsSetup ? "Needs setup: it can be scanned once the platform is detected." : undefined}
        onClick={() => {
          if (!running && !needsSetup) toggle(id);
        }}
      >
        <Checkbox
          checked={isSelected && !needsSetup}
          onToggle={() => toggle(id)}
          label={`Select ${store.domain}`}
          testId={`scan-check-${store.domain}`}
          disabled={running || needsSetup}
        />
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span style={{ color: "#fff", fontWeight: 600, fontSize: 14 }}>{store.domain}</span>
            <ReferenceOnlyTag show={store.counts_in_analysis === false} />
            {needsSetup ? (
              <span
                className="pi-tag pi-tag-warn"
                style={{ fontSize: 11, padding: "2px 8px" }}
                title={store.setup_note || "Waiting for platform detection."}
                data-testid={`scan-needs-setup-${store.domain}`}
              >
                Needs setup
              </span>
            ) : null}
            {switchedOff ? (
              <span
                className="pi-tag"
                style={{ fontSize: 11, padding: "2px 8px" }}
                title="Switched off in Settings (competitor Active or Product Intel switch)."
                data-testid={`scan-switched-off-${store.domain}`}
              >
                Switched off
              </span>
            ) : null}
            <span
              className={`pi-tag ${STATUS_TONE_CLASS[badge.tone] || ""}`}
              style={{ fontSize: 11, padding: "2px 8px" }}
            >
              <BadgeIcon badge={badge} />
              <span>{badge.label}</span>
            </span>
            {scanStore?.status === "running" ? (
              <span className="pi-small" style={{ color: "var(--text-secondary)" }}>
                {countLabel({ latest: scanStore, lastComplete: store.last_complete })}
              </span>
            ) : null}
          </div>
          <div className="pi-scan-meta">
            <span>{lastScanLabel(store.latest)}</span>
            {!hideQueuedZero ? (
              <span data-testid={`scan-count-${store.domain}`}>{countText}</span>
            ) : null}
            {estimateSec > 0 && !needsSetup ? (
              <span
                title={
                  mode === "tracked"
                    ? "Tracked estimate from the measured tracked refresh"
                    : `Estimated ${rowMode.toLowerCase()} scan duration`
                }
              >
                est. {formatDuration(estimateSec)}
                {mode === "tracked" ? " tracked" : ""}
              </span>
            ) : null}
            {tracked > 0 ? (
              <span title="Tracked from verified matches only">
                {formatNumber(tracked)} tracked URLs
              </span>
            ) : null}
          </div>
          {needsSetup && store.setup_note ? (
            <p
              className="pi-small"
              style={{ margin: "6px 0 0", color: "var(--text-secondary)", lineHeight: 1.45, overflowWrap: "anywhere" }}
              data-testid={`scan-setup-note-${store.domain}`}
            >
              {store.setup_note}
            </p>
          ) : null}
          <ScanStoreNotice
            latest={noticeRow}
            rateLimit={store.rate_limit}
            rateLimitedUntil={store.rate_limited_until || scanStore?.rate_limited_until}
            store={store}
            now={now}
          />
        </div>
        <div className="pi-scan-row-actions">
          {rowRunning && scanStore?.status === "running" ? (
            <button
              type="button"
              className="pi-icon-action"
              data-tone="stop"
              disabled={stopping || stopRequested}
              onClick={(event) => {
                event.stopPropagation();
                setStopOpen(true);
              }}
              aria-label={stopRequested ? `Stopping the scan for ${store.domain}` : `Stop the scan for ${store.domain}`}
              title={stopRequested ? "Stopping…" : "Stop this scan"}
            >
              <Square size={11} />
            </button>
          ) : (
            <button
              type="button"
              className="pi-icon-action"
              onClick={(event) => {
                event.stopPropagation();
                requestStart([id]);
              }}
              disabled={busy || rowRunning || running || needsSetup}
              aria-label={`Scan ${store.domain} now`}
              title={needsSetup ? "Needs setup: waiting for platform detection" : running || rowRunning ? "A scan is running" : "Rescan this store"}
              data-testid={`scan-one-${store.domain}`}
            >
              <RotateCw size={13} />
            </button>
          )}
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
          className="pi-shell pi-scan-dialog"
          data-testid="product-scan-dialog"
        >
          <div className="pi-scan-dialog-header">
            <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "flex-start" }}>
              <div style={{ minWidth: 0 }}>
                <h2 id="product-scan-title" style={{ fontSize: 18, fontWeight: 700, color: "#fff", margin: 0 }}>
                  Scan stores
                </h2>
                <p style={{ margin: "4px 0 0", fontSize: 12, color: "var(--text-secondary)" }}>
                  {running
                    ? (stopRequested
                        ? "Stopping the active scan. Products already read are kept."
                        : "Scan in progress. Results update as each store finishes.")
                    : "Free extraction only. Nothing starts until you press Scan."}
                </p>
              </div>
              {/* The ONE close control. The footer has no second X or Done. */}
              <button
                type="button"
                onClick={onClose}
                aria-label="Close"
                title="Close"
                data-testid="scan-close"
                style={{ ...secondaryButton, width: 32, height: 32, padding: 0, flexShrink: 0 }}
              >
                <X size={14} />
              </button>
            </div>

            {running ? (
              <div className="pi-chip-row" style={{ marginTop: 12 }} data-testid="scan-summary">
                <span className={`pi-tag ${stopRequested ? "pi-tag-warn" : "pi-tag-live"}`}>
                  {(() => {
                    const liveStores = liveProgress?.stores || [];
                    const finished = liveStores.filter(
                      (row) => !["queued", "running"].includes(String(row?.status || "")),
                    ).length;
                    const prefix = stopRequested ? "Stopping…" : "Scanning";
                    return liveStores.length
                      ? `${prefix}, ${finished} of ${liveStores.length} stores finished`
                      : `${prefix}…`;
                  })()}
                </span>
              </div>
            ) : (
              <div className="pi-chip-row" style={{ marginTop: 12 }} data-testid="scan-summary">
                <span className="pi-tag">{competitors.length} {competitors.length === 1 ? "competitor" : "competitors"}</span>
                <span className="pi-tag pi-tag-ok">{completeCount} complete</span>
                {attentionCount > 0 ? (
                  <span className="pi-tag pi-tag-warn">
                    {attentionCount} {attentionCount === 1 ? "needs" : "need"} attention
                  </span>
                ) : null}
                <span className="pi-tag">oldest scan {oldestScanLabel}</span>
              </div>
            )}
          </div>

          <div className="pi-scan-dialog-body">
            {running && liveProgress ? (
              <ScanProgressCard payload={liveProgress} now={now} />
            ) : null}

            {summary && !running ? (
              <div className="pi-notice pi-notice-info" style={{ marginBottom: 12 }} role="status">
                {summary.text}
              </div>
            ) : null}

            <section>
              <div className="pi-label">Our catalogue</div>
              {ownStore ? (
                <div className="pi-card pi-own-row" style={{ marginTop: 6, padding: "11px 12px" }} data-testid="scan-own-row">
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "baseline", gap: 6, flexWrap: "wrap" }}>
                      <span style={{ color: "#fff", fontWeight: 600, fontSize: 14 }}>{ownStore.domain}</span>
                      <span className="pi-small">our store</span>
                    </div>
                    <div className="pi-small" style={{ marginTop: 2 }} data-testid="scan-own-count">
                      {ownStore.last_complete
                        ? formatDateTime(
                            ownStore.last_complete.finished_at
                              || ownStore.last_complete.created_at,
                          )
                        : "No complete sync yet"}
                      {ownStore.last_complete
                        ? ` · ${countLabel({ latest: ownStore.last_complete })}`
                        : ""}
                    </div>
                    {/* Our own store is the only default Bright Data host, so its
                        notice is where a fallback scan says how it read the pages. */}
                    <ScanStoreNotice
                      latest={ownStore.latest}
                      rateLimit={ownStore.rate_limit}
                      rateLimitedUntil={ownStore.rate_limited_until}
                      store={ownStore}
                      now={now}
                    />
                  </div>
                  <button
                    type="button"
                    className="pi-icon-action"
                    onClick={() => requestStart([String(ownStore.id)])}
                    disabled={busy || running}
                    aria-label={`Scan ${ownStore.domain} now`}
                    title={running ? "A scan is running" : "Rescan this store"}
                  >
                    <RotateCw size={13} />
                  </button>
                </div>
              ) : (
                <div className="pi-small" style={{ marginTop: 4 }}>Our own store is not configured.</div>
              )}
            </section>

            <section style={{ marginTop: 16 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                <div className="pi-label" style={{ margin: 0 }}>Competitors</div>
                <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <button
                    type="button"
                    className="pi-link-button"
                    onClick={() =>
                      setSelected(
                        allSelected
                          ? new Set()
                          : new Set(enabledCompetitors.map((store) => String(store.id))),
                      )
                    }
                    data-testid="scan-select-all"
                  >
                    {allSelected ? "Clear selection" : "Select all"}
                  </button>
                </div>
              </div>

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
                      className="pi-segment"
                      aria-pressed={filter === value}
                      onClick={() => setFilter(value)}
                      data-testid={`scan-filter-${value}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <span style={{ position: "relative", display: "inline-flex", alignItems: "center", flex: "1 1 150px", maxWidth: 220 }}>
                  <span aria-hidden="true" style={{ position: "absolute", left: 10, display: "inline-flex", color: "var(--text-muted)" }}>
                    <SearchIcon size={13} />
                  </span>
                  <input
                    type="search"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Find a store"
                    aria-label="Find a store"
                    className="pi-control"
                    style={{ paddingLeft: 30, width: "100%" }}
                  />
                </span>
              </div>

              <div className="pi-scan-list" style={{ marginTop: 8 }}>
                {loading && stores.length === 0 ? (
                  <div className="pi-scan-skeletons" aria-label="Loading stores">
                    {[0, 1, 2, 3].map((item) => (
                      <div key={item} className="pi-scan-skeleton" />
                    ))}
                  </div>
                ) : null}
                {!loading && visibleCompetitors.length === 0 ? (
                  <div className="pi-scan-empty" data-testid="scan-list-empty">
                    No store matches this filter.
                  </div>
                ) : null}
                {visibleCompetitors.map(storeRow)}
              </div>
            </section>

            <section className="pi-scope-grid" style={{ marginTop: 16 }}>
              <div className="pi-scope-block">
                <div className="pi-field-label">Scan type</div>
                <div className="pi-chip-row" role="group" aria-label="Scan type">
                  {Object.entries(MODE_LABELS).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      className="pi-segment"
                      aria-pressed={mode === value}
                      onClick={() => setMode(value)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="pi-small" style={{ marginTop: 6 }}>
                  {mode === "tracked"
                    ? "Reads only product URLs that already have a verified match."
                    : "Reads every product page available in each selected store."}
                </div>
              </div>
              {mode !== "tracked" &&
              estimate?.stores?.find((store) => store.domain === "watsans.lk")?.brand_scope_available ? (
                <div className="pi-scope-block">
                  <div className="pi-field-label">Brands</div>
                  <div className="pi-chip-row" role="group" aria-label="Brands">
                    <button
                      type="button"
                      className="pi-segment"
                      aria-pressed={scope === "brand_scoped"}
                      onClick={() => setScope("brand_scoped")}
                    >
                      Our brands only
                    </button>
                    <button
                      type="button"
                      className="pi-segment"
                      aria-pressed={scope === "full_catalogue"}
                      onClick={() => setScope("full_catalogue")}
                    >
                      All brands
                    </button>
                  </div>
                  <div className="pi-small" style={{ marginTop: 6 }}>
                    {scope === "brand_scoped"
                      ? "Limits Watsans to brands in our catalogue."
                      : "Reads all brands listed on Watsans."}
                  </div>
                </div>
              ) : null}
            </section>

            {error ? (
              <div className="pi-notice pi-notice-error" style={{ marginTop: 12 }} role="alert">
                {error}
              </div>
            ) : null}

            {cooldownNotice ? (
              <div
                className="pi-notice pi-notice-warn"
                style={{ marginTop: 12, fontSize: 12 }}
                role="status"
                data-testid="scan-cooldown-notice"
              >
                {cooldownNotice}
              </div>
            ) : null}

            <div className="pi-scan-bottom-group">
              {trackedStores.length > 0 ? (
                <details className="pi-disclosure">
                  <summary className="pi-disclosure-summary" data-testid="scan-tracked-disclosure">
                    <span>What will be scanned ({trackedStores.length} tracked stores)</span>
                    <ChevronDown size={13} className="pi-disclosure-chevron" />
                  </summary>
                  <div className="pi-tracked-list">
                    {trackedStores.map((item) => (
                      <div key={item.domain} className="pi-tracked-item">
                        <span style={{ color: "var(--text-primary)" }}>{item.domain}</span>
                        <span style={{ fontVariantNumeric: "tabular-nums" }}>
                          {formatNumber(item.count)} URLs
                        </span>
                      </div>
                    ))}
                  </div>
                </details>
              ) : null}

              <details className="pi-disclosure" open={false}>
                <summary className="pi-disclosure-summary" data-testid="scan-recent-disclosure">
                  <span>Recent scans ({recent.length})</span>
                  <ChevronDown size={13} className="pi-disclosure-chevron" />
                </summary>
                <div style={{ marginTop: 8 }}>
                  {recent.length === 0 ? (
                    <div className="pi-small">No scans yet.</div>
                  ) : (
                    recent.map((latest) => (
                      <div
                        key={`${latest.id}-${latest.finished_at}`}
                        className="pi-small"
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          gap: 8,
                          padding: "6px 0",
                          borderBottom: "1px solid rgba(148,163,184,0.08)",
                        }}
                      >
                        <span>{formatDateTime(latest.finished_at || latest.created_at)}</span>
                        <span>{MODE_LABELS[latest.mode] || latest.mode || "Full catalogue"}</span>
                        <span>{STORE_STATUS[latest.status] || latest.status}</span>
                      </div>
                    ))
                  )}
                </div>
              </details>

              <div className="pi-scan-helper-line">
                <span className="pi-small">
                  Closing leaves the worker running; results appear as each store finishes.
                  {estimate?.first_scan ? " Estimates come from test runs, not yet measured here." : ""}
                </span>
                <a
                  href="/product-intel?tab=changes"
                  className="pi-details-link"
                  onClick={(event) => {
                    event.preventDefault();
                    onClose();
                  }}
                >
                  <span>See price changes</span>
                  <ExternalLink size={11} />
                </a>
              </div>
            </div>
          </div>

          {/* Opaque footer with a top border. `.pi-scan-dialog-body` carries the
              bottom padding, so nothing hides underneath it. */}
          <div data-testid="scan-footer" className="pi-scan-dialog-footer">
            {footerState.mode === "running" ? (
              <>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <span className="pi-muted" data-testid="scan-footer-reason">
                    {footerState.reason}
                  </span>
                </div>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="pi-btn-warn"
                    disabled={footerState.stopDisabled}
                    onClick={() => setStopOpen(true)}
                    data-testid="scan-footer-stop"
                    title={footerState.stopTitle}
                  >
                    <Square size={12} /> {footerState.stopLabel}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <span className="pi-small" style={{ marginRight: 2, fontVariantNumeric: "tabular-nums" }}>
                    {formatNumber(selected.size)} selected
                  </span>
                  <button
                    type="button"
                    className="pi-btn-ghost"
                    onClick={() => setSelected(new Set())}
                    disabled={selected.size === 0}
                    title={footerState.clearTitle}
                    data-testid="scan-clear"
                  >
                    Clear
                  </button>
                </div>
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  {failedStores.length > 0 ? (
                    <button
                      type="button"
                      className="pi-btn-secondary"
                      onClick={() => requestStart(failedStores.map((store) => String(store.id)))}
                      disabled={footerState.rescanFailedDisabled}
                      title={footerState.rescanFailedTitle}
                      data-testid="scan-rescan-failed"
                    >
                      {footerState.rescanFailedLabel}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="pi-btn-secondary"
                    onClick={() => requestStart(competitors.map((store) => String(store.id)))}
                    disabled={footerState.scanAllDisabled}
                    title={footerState.scanAllTitle}
                    data-testid="scan-all"
                  >
                    Scan all
                  </button>
                  <button
                    type="button"
                    className="pi-btn-primary"
                    onClick={() => requestStart([...selected])}
                    disabled={footerState.scanSelectedDisabled}
                    title={footerState.scanSelectedTitle}
                    data-testid="product-scan-start"
                  >
                    <PlayCircle size={15} />
                    <span>{busy ? "Starting…" : `Scan selected (${selected.size})`}</span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      <StopProductScanDialog
        open={stopOpen}
        busy={stopping}
        error={stopError}
        onCancel={() => setStopOpen(false)}
        onConfirm={confirmStop}
      />

      <WatsansSlowScanDialog
        open={Boolean(pendingSlowStart) && Boolean(slowCopy)}
        copy={slowCopy}
        onCancel={() => setPendingSlowStart(null)}
        onContinue={confirmSlowStart}
      />
    </>,
    document.body,
  );
}

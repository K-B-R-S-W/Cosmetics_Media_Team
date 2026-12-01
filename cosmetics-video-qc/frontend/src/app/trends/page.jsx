"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  Download,
  EyeOff,
  ExternalLink,
  Flame,
  History,
  Loader2,
  RefreshCw,
  Sparkles,
  TrendingUp,
} from "lucide-react";

import TrendsTabBar from "./TabBar";
import TrendCard from "./TrendCard";
import TrendEmbedDialog from "./TrendEmbedDialog";
import ShortlistCard from "./ShortlistCard";
import TrendPlayer from "./TrendPlayer";
import { useTrendsDialog } from "./useTrendsDialog";
import { TR } from "./theme";
import {
  DEFAULT_COST_PER_RESULT_USD,
  DEFAULT_MIN_VIEWS,
  DEFAULT_RESULTS_CAP,
  DEFAULT_RESULTS_PER_SEED,
  AGE_OPTIONS,
  DEFAULT_WINDOW_DAYS,
  LANGUAGE_OPTIONS,
  SORT_LABELS,
  SORT_KEYS,
  TRENDS_TAB_LATEST,
  TRENDS_TAB_SHORTLIST,
  estimatedScanCost,
} from "@/lib/trends/constants.js";
import { buildLatestView, buildShortlistView } from "@/lib/trends/list.js";
import { trendScanBanner } from "@/lib/trends/scanBanner.js";

const TABS = [
  { id: TRENDS_TAB_LATEST, label: "Latest Trends", icon: Flame },
  { id: TRENDS_TAB_SHORTLIST, label: "Shortlist", icon: History },
];

/** Shown, not thrown, while this deployment has no worker that can run a scan. */
const WORKER_OFF_MESSAGE =
  "Trends saving is not switched on in this deployment yet. Browsing works; scanning, saving and retrying start after the worker update.";

/**
 * Shown, not thrown, when every source has been deleted. A scan with no sources would
 * cost nothing and find nothing, so the button is simply off.
 */
const NO_SOURCES_MESSAGE =
  "No Trend sources yet. Add one in Settings, then a scan can run.";

/** How long the "Reel hidden. Undo" offer stays on screen. */
const HIDDEN_MESSAGE_MS = 6000;

export default function TrendsPage() {
  const [tab, setTab] = useState(TRENDS_TAB_LATEST);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  // Whether this deployment's worker knows the trends run types. Until the worker
  // is redeployed the page offers the data but disables every action that needs it.
  const [workerEnabled, setWorkerEnabled] = useState(true);
  // Active seed count, used only for the scan estimate. Kept separate from the
  // visible cards so a filter can never change the quoted price.
  const [seedCount, setSeedCount] = useState(0);
  const [language, setLanguage] = useState("all");
  const [minViews, setMinViews] = useState(DEFAULT_MIN_VIEWS);
  const [maxAgeDays, setMaxAgeDays] = useState(DEFAULT_WINDOW_DAYS);
  const [sort, setSort] = useState("outlier");
  const [selected, setSelected] = useState(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [unshortlistTarget, setUnshortlistTarget] = useState(null);
  // The item whose popup is open, and why (cover click vs "Play saved").
  const [playerItem, setPlayerItem] = useState(null);
  const [scanState, setScanState] = useState({ running: false, message: null });
  // The live scan, from the same GET the history uses. STEP 3 shows it and lets
  // a queued scan be cancelled; nothing has been spent while it is queued.
  const [activeScan, setActiveScan] = useState(null);
  const [cancelBusy, setCancelBusy] = useState(false);
  // The wake outcome of the last Find New Reels, so the banner can say Starting
  // worker / Queued - worker not started with the real reason.
  const [scanWake, setScanWake] = useState(null);
  const [busyIds, setBusyIds] = useState(() => new Set());
  // The "Reel hidden. Undo" offer: the item that was hidden, cleared after 6s.
  const [hiddenToast, setHiddenToast] = useState(null);
  // One line for screen readers, so Shortlisted/Hidden is announced without a visual
  // change the sighted user would have to read.
  const [announcement, setAnnouncement] = useState("");

  const loadScanStatus = useCallback(async () => {
    try {
      const response = await fetch("/api/trends/scans", { cache: "no-store" });
      if (!response.ok) return null;
      const body = await response.json().catch(() => ({}));
      setActiveScan(body.active || null);
      return body.active || null;
    } catch {
      // A failed status read leaves the last known state; it never blocks the grid.
      return null;
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [itemsResponse, estimateResponse] = await Promise.all([
        fetch("/api/trends/items", { cache: "no-store" }),
        fetch("/api/trends/scans/estimate", { cache: "no-store" }),
        loadScanStatus(),
      ]);
      if (!itemsResponse.ok) throw new Error("Could not load trends");
      const body = await itemsResponse.json();
      setItems(Array.isArray(body.items) ? body.items : []);
      setWorkerEnabled(body.workerEnabled !== false);
      if (estimateResponse.ok) {
        const estimateBody = await estimateResponse.json().catch(() => ({}));
        if (Number.isInteger(estimateBody.seedCount)) setSeedCount(estimateBody.seedCount);
      }
    } catch (err) {
      setError(err.message || "Could not load trends");
    } finally {
      setLoading(false);
    }
  }, [loadScanStatus]);

  useEffect(() => {
    load();
  }, [load]);

  // Keep the banner honest while a scan is live: queued -> running -> gone.
  const activeScanId = activeScan?.id || null;
  useEffect(() => {
    if (!activeScanId) return undefined;
    const timer = setInterval(() => {
      loadScanStatus();
    }, 5000);
    return () => clearInterval(timer);
  }, [activeScanId, loadScanStatus]);

  const latest = useMemo(
    () => buildLatestView(items, { language, minViews, maxAgeDays, sort }),
    [items, language, minViews, maxAgeDays, sort],
  );
  const shortlist = useMemo(() => buildShortlistView(items, { sort }), [items, sort]);

  const patchItem = useCallback(async (videoId, patch) => {
    setBusyIds((prev) => new Set(prev).add(videoId));
    try {
      const response = await fetch("/api/trends/items", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoId, ...patch }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not update the item");
      setItems((prev) => prev.map((item) => (
        item.video_id === videoId ? { ...item, ...body.item } : item
      )));
      return body.item;
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(videoId);
        return next;
      });
    }
  }, []);

  const mergeItem = useCallback((nextItem) => {
    if (!nextItem) return;
    setItems((prev) => prev.map((item) => (
      item.video_id === nextItem.video_id ? { ...item, ...nextItem } : item
    )));
  }, []);

  const shortlistItem = useCallback(async (item) => {
    setBusyIds((prev) => new Set(prev).add(item.video_id));
    try {
      const response = await fetch("/api/trends/shortlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoId: item.video_id }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not shortlist the video");
      mergeItem(body.item);
      return body;
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(item.video_id);
        return next;
      });
    }
  }, [mergeItem]);

  const retryVideo = useCallback(async (item) => {
    setBusyIds((prev) => new Set(prev).add(item.video_id));
    try {
      const response = await fetch("/api/trends/video/retry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoId: item.video_id }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not download the video again");
      mergeItem(body.item);
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(item.video_id);
        return next;
      });
    }
  }, [mergeItem]);

  /**
   * Un-shortlist. The stored video object is deleted (the owner's one approved
   * deletion); the row, its cover, its note and its format tag all stay. On
   * success the card leaves the Shortlist tab because its status is "new".
   */
  const unshortlist = useCallback(async (item) => {
    setBusyIds((prev) => new Set(prev).add(item.video_id));
    try {
      const response = await fetch("/api/trends/shortlist", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoId: item.video_id }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not remove it from the Shortlist");
      mergeItem(body.item);
      setPlayerItem(null);
      return body;
    } finally {
      setBusyIds((prev) => {
        const next = new Set(prev);
        next.delete(item.video_id);
        return next;
      });
    }
  }, [mergeItem]);

  /**
   * The one Shortlist action, shared by the grid card and the popup.
   *
   * The card used to call `shortlistItem` inline; the popup needs exactly the same
   * behaviour, so both now go through this handler. Nothing is duplicated and the
   * popup gets the same instant return, the same row update and the same error.
   */
  const handleShortlist = useCallback(async (item) => {
    if (!workerEnabled) return null;
    const result = await shortlistItem(item);
    setAnnouncement("Reel shortlisted.");
    return result;
  }, [shortlistItem, workerEnabled]);

  /**
   * The one "Not relevant" action, shared by the grid card and the popup.
   *
   * Hiding is reversible: the row keeps its status "hidden" and the undo puts "new"
   * back. No row is ever deleted here.
   */
  const hideTimer = useRef(null);

  const handleHide = useCallback(async (item) => {
    const updated = await patchItem(item.video_id, { status: "hidden" });
    setAnnouncement("Reel hidden.");
    // One message at a time: a second hide replaces the first offer.
    if (hideTimer.current) clearTimeout(hideTimer.current);
    setHiddenToast({ item, token: Date.now() });
    hideTimer.current = setTimeout(() => setHiddenToast(null), HIDDEN_MESSAGE_MS);
    return updated;
  }, [patchItem]);

  const undoHide = useCallback(async () => {
    const target = hiddenToast?.item;
    if (!target) return;
    if (hideTimer.current) clearTimeout(hideTimer.current);
    try {
      await patchItem(target.video_id, { status: "new" });
      setAnnouncement("Reel restored.");
      setHiddenToast(null);
    } catch {
      // Keep the offer on screen so Undo can be tried again.
    }
  }, [hiddenToast, patchItem]);

  useEffect(() => () => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
  }, []);

  async function runScan() {
    setConfirmOpen(false);
    setScanState({ running: true, message: null });
    try {
      const response = await fetch("/api/trends/scans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          resultsPerSeed: DEFAULT_RESULTS_PER_SEED,
          resultsCap: DEFAULT_RESULTS_CAP,
        }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status === 409) {
          // A live scan already exists: show ITS real state instead of the bare
          // "A scan is already running" sentence.
          setScanState({ running: false, message: null });
          await loadScanStatus();
          return;
        }
        throw new Error(body.error || "Could not start the scan");
      }
      // The REAL wake outcome: started / already running / disabled / failed.
      setScanWake(body.wake || null);
      setScanState({ running: false, message: null });
      await loadScanStatus();
    } catch (err) {
      setScanState({ running: false, message: err.message || "Could not start the scan" });
    }
  }

  async function cancelScan() {
    if (!activeScan?.id) return;
    setCancelBusy(true);
    try {
      const response = await fetch("/api/trends/scans/cancel", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runId: activeScan.id }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not cancel the scan");
      setScanState({ running: false, message: "Scan cancelled." });
      setScanWake(null);
      setActiveScan(null);
    } catch (err) {
      setScanState({ running: false, message: err.message || "Could not cancel the scan" });
      await loadScanStatus();
    } finally {
      setCancelBusy(false);
    }
  }

  const activeItems = tab === TRENDS_TAB_LATEST ? latest : shortlist;
  // No sources means nothing to scan: the button offers a plain explanation instead.
  const noSources = seedCount === 0;
  const scanDisabled = scanState.running || !workerEnabled || noSources || Boolean(activeScan);
  const scanTitle = !workerEnabled
    ? WORKER_OFF_MESSAGE
    : noSources
      ? NO_SOURCES_MESSAGE
      : activeScan
        ? "A scan is already queued or running."
        : undefined;
  const scanBanner = trendScanBanner({ active: activeScan, wake: scanWake });

  return (
    <div className={TR.shell}>
      <header className={TR.header}>
        <div>
          <h1 style={{ fontSize: "24px", fontWeight: "800", color: "#fff" }}>Trends</h1>
          <p className={TR.subtitle}>
            TikTok reels worth borrowing for the shop. Scan, shortlist, replay.
          </p>
        </div>
        <button
          type="button"
          className={TR.scanButton}
          onClick={() => setConfirmOpen(true)}
          disabled={scanDisabled}
          title={scanTitle}
          data-testid="trends-scan-button"
        >
          {scanState.running ? <Loader2 size={16} className="animate-spin" /> : <Sparkles size={16} />}
          <span>{scanState.running ? "Starting..." : "Find New Reels"}</span>
        </button>
      </header>

      {!workerEnabled ? (
        <div className={TR.notice} role="status" data-testid="trends-worker-off">
          {WORKER_OFF_MESSAGE}
        </div>
      ) : null}

      {noSources && workerEnabled ? (
        <div className={TR.notice} role="status" data-testid="trends-no-sources">
          {NO_SOURCES_MESSAGE}
        </div>
      ) : null}

      {scanState.message ? (
        <div className={TR.notice} role="status" data-testid="trends-scan-notice">
          {scanState.message}
        </div>
      ) : null}

      {activeScan || scanBanner ? (
        <div
          className={TR.notice}
          role="status"
          data-testid="trends-scan-banner"
          data-state={scanBanner?.state || "queued"}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <span>
              <strong>{scanBanner?.title}.</strong> {scanBanner?.text}
            </span>
            {activeScan?.status === "queued" ? (
              <button
                type="button"
                className={TR.smallButton}
                onClick={cancelScan}
                disabled={cancelBusy}
                data-testid="trends-cancel-scan"
              >
                {cancelBusy ? "Cancelling..." : "Cancel scan"}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* The undo offer for "Not relevant". Same shape as the Product Intel review
          queue's notice + Undo, copied into the Trends scope rather than shared. */}
      {hiddenToast ? (
        <div className={TR.noticeInfo} role="status" data-testid="trends-hidden-notice">
          <span>Reel hidden.</span>
          <button
            type="button"
            className={TR.undoButton}
            onClick={undoHide}
            data-testid="trends-undo-hide"
          >
            Undo
          </button>
        </div>
      ) : null}

      {/* Announced, not drawn: the visible change is the card or the button. */}
      <p className={TR.srOnly} role="status" aria-live="polite" data-testid="trends-announcement">
        {announcement}
      </p>

      <TrendsTabBar
        tabs={TABS.map((entry) => ({
          ...entry,
          count: entry.id === TRENDS_TAB_SHORTLIST ? shortlist.length : undefined,
        }))}
        active={tab}
        onChange={setTab}
      />

      <div className={TR.toolbar} role="group" aria-label="Trend filters">
        <div className={TR.filterGroup}>
          <span className={TR.filterLabel}>LANGUAGE</span>
          <select
            className={TR.select}
            value={language}
            onChange={(event) => setLanguage(event.target.value)}
            aria-label="Filter by language"
            data-testid="trends-language"
          >
            {LANGUAGE_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>{option.label}</option>
            ))}
          </select>
        </div>
        <div className={TR.filterGroup}>
          <span className={TR.filterLabel}>MIN VIEWS</span>
          <input
            className={TR.input}
            type="number"
            min={0}
            step={1000}
            value={minViews}
            onChange={(event) => setMinViews(Number(event.target.value) || 0)}
            aria-label="Minimum views"
            data-testid="trends-min-views"
          />
        </div>
        <div className={TR.filterGroup}>
          <span className={TR.filterLabel}>AGE</span>
          <select
            className={TR.select}
            value={maxAgeDays}
            onChange={(event) => setMaxAgeDays(Number(event.target.value) || DEFAULT_WINDOW_DAYS)}
            aria-label="Maximum age"
            data-testid="trends-max-age"
          >
            {AGE_OPTIONS.map((option) => (
              <option key={option.days} value={option.days}>{option.label}</option>
            ))}
          </select>
        </div>
        <div className={TR.filterGroup}>
          <span className={TR.filterLabel}>SORT</span>
          <select
            className={TR.select}
            value={sort}
            onChange={(event) => setSort(event.target.value)}
            aria-label="Sort trends"
            data-testid="trends-sort"
          >
            {SORT_KEYS.map((key) => (
              <option key={key} value={key}>{SORT_LABELS[key]}</option>
            ))}
          </select>
        </div>
        <button type="button" className={TR.ghostButton} onClick={load} disabled={loading}>
          <RefreshCw size={14} /> Refresh
        </button>
      </div>

      {loading ? (
        <div className={TR.grid} data-testid="trends-loading">
          {Array.from({ length: 8 }).map((_, index) => (
            <div key={index} className={TR.skeleton} />
          ))}
        </div>
      ) : error ? (
        <div className={TR.error} role="alert" data-testid="trends-error">
          <AlertCircle size={18} />
          <span>{error}</span>
          <button type="button" className={TR.smallButton} onClick={load}>Retry</button>
        </div>
      ) : activeItems.length === 0 ? (
        <div className={TR.empty} data-testid="trends-empty">
          {tab === TRENDS_TAB_LATEST
            ? "No trends match these filters yet. Run a scan or relax the filters."
            : "Nothing shortlisted yet. Shortlist a reel from Latest Trends."}
        </div>
      ) : tab === TRENDS_TAB_LATEST ? (
        <div className={TR.grid} data-testid="trends-grid" role="list">
          {activeItems.map((item) => {
            const shortlisted = String(item.status || "") === "shortlisted";
            return (
              <TrendCard
                key={item.video_id}
                item={item}
                onOpenCover={() => setSelected(item)}
                actions={(
                  <>
                    <button
                      type="button"
                      className={TR.smallButton}
                      onClick={() => handleShortlist(item).catch(() => {})}
                      disabled={busyIds.has(item.video_id) || shortlisted || !workerEnabled}
                      title={workerEnabled ? undefined : WORKER_OFF_MESSAGE}
                      data-testid="trends-shortlist-button"
                    >
                      {shortlisted ? <Check size={13} /> : <Download size={13} />}
                      {shortlisted ? "Shortlisted" : "Shortlist"}
                    </button>
                    <button
                      type="button"
                      className={TR.smallButton}
                      onClick={() => handleHide(item).catch(() => {})}
                      disabled={busyIds.has(item.video_id)}
                    >
                      <EyeOff size={13} /> Not relevant
                    </button>
                    {item.link ? (
                      <a className={TR.smallButton} href={item.link} target="_blank" rel="noreferrer noopener">
                        <ExternalLink size={13} /> TikTok
                      </a>
                    ) : null}
                  </>
                )}
              />
            );
          })}
        </div>
      ) : (
        <div className={`${TR.grid} ${TR.shortlistList}`} data-testid="trends-shortlist" role="list">
          {activeItems.map((item) => (
            <ShortlistCard
              key={item.video_id}
              item={item}
              busy={busyIds.has(item.video_id)}
              workerEnabled={workerEnabled}
              onOpen={() => setSelected(item)}
              onPlay={() => setPlayerItem(item)}
              onPatch={(patch) => patchItem(item.video_id, patch).catch(() => {})}
              onRetry={() => retryVideo(item).catch(() => {})}
              onUnshortlist={() => setUnshortlistTarget(item)}
            />
          ))}
        </div>
      )}

      {selected ? (
        <TrendEmbedDialog
          // Read the row from `items`, not from the click-time snapshot, so a status
          // change made inside the popup (Shortlist) is reflected immediately.
          item={items.find((row) => row.video_id === selected.video_id) || selected}
          busy={busyIds.has(selected.video_id)}
          workerEnabled={workerEnabled}
          workerOffMessage={WORKER_OFF_MESSAGE}
          onShortlist={handleShortlist}
          onHide={async (item) => {
            // Closing first matches the card, where the row leaves the grid at once.
            setSelected(null);
            await handleHide(item);
          }}
          onClose={() => setSelected(null)}
        />
      ) : null}

      {playerItem ? (
        <TrendPlayer
          item={playerItem}
          workerEnabled={workerEnabled}
          onClose={() => setPlayerItem(null)}
          onRetry={() => {
            retryVideo(playerItem).catch(() => {});
            setPlayerItem(null);
          }}
          onExpired={(item) => mergeItem({ ...item, video_status: "expired" })}
        />
      ) : null}

      {confirmOpen ? (
        <ScanConfirmDialog
          seedCount={seedCount}
          onCancel={() => setConfirmOpen(false)}
          onConfirm={runScan}
        />
      ) : null}

      {unshortlistTarget ? (
        <UnshortlistDialog
          item={unshortlistTarget}
          busy={busyIds.has(unshortlistTarget.video_id)}
          onCancel={() => setUnshortlistTarget(null)}
          onConfirm={() => {
            const target = unshortlistTarget;
            setUnshortlistTarget(null);
            unshortlist(target).catch(() => {});
          }}
        />
      ) : null}
    </div>
  );
}

function ScanConfirmDialog({ seedCount, onCancel, onConfirm }) {
  const { panelRef, onOverlayClick } = useTrendsDialog(true, onCancel);
  // With no sources the requested result count is 0, so the estimate is $0.000 — never
  // NaN, which is what `Math.min(0, cap) || cap` used to produce by falling back to
  // the full cap for a zero and quoting a price for a scan that cannot run.
  const requested = Math.min(Number(seedCount || 0) * DEFAULT_RESULTS_PER_SEED, DEFAULT_RESULTS_CAP);
  const estimate = estimatedScanCost(requested, DEFAULT_COST_PER_RESULT_USD);
  return (
    <div className={TR.modalOverlay} role="presentation" onClick={onOverlayClick}>
      <div
        ref={panelRef}
        className="tr-confirm"
        role="dialog"
        aria-modal="true"
        aria-label="Confirm Trends scan"
        tabIndex={-1}
      >
        <h2>Scan TikTok for new reels?</h2>
        <p>
          This runs the TikTok search across every active source and keeps reels from the last{" "}
          {DEFAULT_WINDOW_DAYS} days.
        </p>
        <p className="tr-confirm-estimate" data-testid="trends-estimate">
          Estimated cost: <strong>${estimate.toFixed(3)}</strong>{" "}
          <span>(estimate only; the run records the real Apify cost)</span>
        </p>
        <div className="tr-confirm-actions">
          <button type="button" className={TR.ghostButton} onClick={onCancel}>Cancel</button>
          <button type="button" className={TR.scanButton} onClick={onConfirm} data-testid="trends-confirm-scan">
            <TrendingUp size={16} /> Start scan
          </button>
        </div>
      </div>
    </div>
  );
}

function UnshortlistDialog({ item, busy, onCancel, onConfirm }) {
  const { panelRef, onOverlayClick } = useTrendsDialog(true, onCancel);
  return (
    <div className={TR.modalOverlay} role="presentation" onClick={onOverlayClick}>
      <div
        ref={panelRef}
        className="tr-confirm"
        role="dialog"
        aria-modal="true"
        aria-label="Remove from Shortlist"
        tabIndex={-1}
      >
        <h2>Remove from Shortlist?</h2>
        <p>
          The saved video will be deleted. The reel goes back to Latest Trends.
        </p>
        <p className="tr-confirm-caption" title={item.caption || ""}>
          {item.caption || "No caption"}
        </p>
        <div className="tr-confirm-actions">
          <button type="button" className={TR.ghostButton} onClick={onCancel}>Cancel</button>
          <button
            type="button"
            className={TR.scanButton}
            onClick={onConfirm}
            disabled={busy}
            data-testid="trends-confirm-unshortlist"
          >
            Remove from Shortlist
          </button>
        </div>
      </div>
    </div>
  );
}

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
  Info,
  Loader2,
  Music2,
  RefreshCw,
  Sparkles,
  TrendingUp,
} from "lucide-react";

import MusicShortlist from "./MusicShortlist";
import MusicTab from "./MusicTab";
import PlatformTabs from "./PlatformTabs";
import ShortlistKindTabs from "./ShortlistKindTabs";
import useMusic from "./useMusic";
import TrendsTabBar from "./TabBar";
import TrendCard from "./TrendCard";
import TrendEmbedDialog from "./TrendEmbedDialog";
import PageNotice from "./PageNotice";
import ScanOutcomeCard from "./ScanOutcomeCard";
import ScanProgressCard from "./ScanProgressCard";
import ShortlistCard from "./ShortlistCard";
import TrendPlayer from "./TrendPlayer";
import { useTrendsDialog } from "./useTrendsDialog";
import { TR } from "./theme";
import {
  DEFAULT_MIN_VIEWS,
  FACEBOOK_WINDOW_DAYS,
  ageOptionsFor,
  defaultAgeFor,
  DEFAULT_WINDOW_DAYS,
  DEFAULT_SORT,
  LANGUAGE_OPTIONS,
  PLATFORM_LABELS,
  REGION_FILTERS,
  SORT_LABELS,
  SORT_KEYS,
  SHORTLIST_KIND_MUSIC,
  SHORTLIST_KIND_REELS,
  TRENDS_TAB_LATEST,
  TRENDS_TAB_MUSIC,
  TRENDS_TAB_SHORTLIST,
  SCAN_PROGRESS_POLL_MS,
  estimatedScanCost,
  platformCostPerResult,
  platformResultsCap,
  platformResultsPerSeed,
} from "@/lib/trends/constants.js";
import {
  buildLatestView,
  buildShortlistView,
  countByPlatform,
  isLowRelevance,
  platformOf,
  visibleItems,
} from "@/lib/trends/list.js";
import { categoryLabel, decodeUnicodeEscapes } from "@/lib/trends/format.js";
import { isShortlistedSong } from "@/lib/trends/music.js";
import { scanOutcome, scanProgress, elapsedSeconds, pastHardDeadline, STALLED_SCAN_MESSAGE } from "@/lib/trends/progress.js";
import { trendScanBanner } from "@/lib/trends/scanBanner.js";

const TABS = [
  { id: TRENDS_TAB_LATEST, label: "Latest Trends", icon: Flame },
  { id: TRENDS_TAB_MUSIC, label: "Latest Music", icon: Music2 },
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
  const [sort, setSort] = useState(DEFAULT_SORT);
  // Latest Trends shows ONE platform at a time (the scan is per platform); the
  // Shortlist keeps every platform together by default, filterable by platform.
  const [platform, setPlatform] = useState("tiktok");
  // The age limit is remembered per platform: Facebook's reels are months old.
  const [ageByPlatform, setAgeByPlatform] = useState({});
  const maxAgeDays = ageByPlatform[platform] ?? defaultAgeFor(platform);
  const setMaxAgeDays = (days) => setAgeByPlatform((prev) => ({ ...prev, [platform]: days }));
  const [shortlistPlatform, setShortlistPlatform] = useState("all");
  const [category, setCategory] = useState("all");
  const [region, setRegion] = useState("both");
  // Low-relevance reels are hidden by default but never dropped: this shows them.
  const [showLowRelevance, setShowLowRelevance] = useState(false);
  const [categories, setCategories] = useState([]);
  // Active sources per platform, for the scan button and the confirm dialog.
  const [seedCountByPlatform, setSeedCountByPlatform] = useState(null);
  const [selected, setSelected] = useState(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [unshortlistTarget, setUnshortlistTarget] = useState(null);
  // The item whose popup is open, and why (cover click vs "Play saved").
  const [playerItem, setPlayerItem] = useState(null);
  const [scanState, setScanState] = useState({ running: false, message: null });
  // The live scan, from the same GET the history uses. STEP 3 shows it and lets
  // a queued scan be cancelled; nothing has been spent while it is queued.
  const [activeScan, setActiveScan] = useState(null);
  // The latest run from the same GET, used to report a REAL outcome when the active
  // scan disappears (A2) without a second request.
  const [latestRun, setLatestRun] = useState(null);
  // The one-shot outcome notice after a scan ends. Cleared on the next scan.
  const [scanOutcomeNotice, setScanOutcomeNotice] = useState(null);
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
  // Latest Music + the Music half of the Shortlist. Loaded lazily (first time either is
  // opened), so Latest Trends never waits on it. The badge uses the count the items
  // read already returns until the songs themselves are loaded.
  const music = useMusic();
  const [shortlistKind, setShortlistKind] = useState(SHORTLIST_KIND_REELS);
  const [musicShortlistedBase, setMusicShortlistedBase] = useState(0);
  const needsMusic = tab === TRENDS_TAB_MUSIC || (tab === TRENDS_TAB_SHORTLIST && shortlistKind === SHORTLIST_KIND_MUSIC);
  const loadMusic = music.load;
  useEffect(() => {
    if (needsMusic && !music.loaded && !music.loading && !music.error) loadMusic();
  }, [needsMusic, music.loaded, music.loading, music.error, loadMusic]);
  const musicShortlistedCount = music.loaded
    ? music.rows.filter(isShortlistedSong).length
    : musicShortlistedBase;

  // The active id the current wake belongs to. It lets a reload pick up the
  // stale re-wake outcome, while the POST response is not overwritten by the
  // immediate GET that follows it.
  const activeScanIdRef = useRef(null);

  const loadScanStatus = useCallback(async ({ preserveWake = false } = {}) => {
    try {
      const response = await fetch("/api/trends/scans", { cache: "no-store" });
      if (!response.ok) return null;
      const body = await response.json().catch(() => ({}));
      const active = body.active || null;
      setActiveScan(active);
      if (body.seedCountByPlatform && typeof body.seedCountByPlatform === "object") {
        setSeedCountByPlatform(body.seedCountByPlatform);
      }
      const nextId = active?.id || null;
      if (preserveWake) {
        activeScanIdRef.current = nextId;
        if (body.wake) setScanWake(body.wake);
      } else if (nextId !== activeScanIdRef.current) {
        // A different scan (or none) owns the banner now: drop the previous wake.
        activeScanIdRef.current = nextId;
        setScanWake(body.wake || null);
      } else if (body.wake) {
        // The same queued scan has now been re-woken (or hit the attempt limit).
        setScanWake(body.wake);
      }
      // The most recent run, so the page can report its REAL outcome once the active
      // scan disappears (A2). The history is already in the same response: no extra
      // request, and no polling of items.
      setLatestRun(Array.isArray(body.runs) && body.runs.length ? body.runs[0] : null);
      return active;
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
      setCategories(Array.isArray(body.categories) ? body.categories : []);
      setMusicShortlistedBase(Number(body.musicShortlisted) || 0);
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

  /**
   * ONE items read, without touching the loading skeleton or the estimate.
   *
   * A2 needs exactly this at the moment a scan ends: the grid behind the banner must
   * pick up the new reels without a manual page refresh. It is called once per scan
   * end and never on a timer, so there is no item polling.
   */
  const loadItems = useCallback(async () => {
    try {
      const response = await fetch("/api/trends/items", { cache: "no-store" });
      if (!response.ok) return;
      const body = await response.json().catch(() => ({}));
      if (Array.isArray(body.items)) setItems(body.items);
      if (Array.isArray(body.categories)) setCategories(body.categories);
      if (body.workerEnabled === false) setWorkerEnabled(false);
    } catch {
      // A failed refresh leaves the current grid in place; the user can hit Refresh.
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Keep the banner honest while a scan is live: queued -> running -> collecting ->
  // scoring -> saving -> gone, every 3 s. It is ONE light row read (the same GET the
  // page already uses) and the interval stops the moment no scan is active.
  const activeScanId = activeScan?.id || null;
  useEffect(() => {
    if (!activeScanId) return undefined;
    const timer = setInterval(() => {
      loadScanStatus();
    }, SCAN_PROGRESS_POLL_MS);
    return () => clearInterval(timer);
  }, [activeScanId, loadScanStatus]);

  // A2: when a scan goes from present to gone, reload the items ONCE and say what
  // really happened. This is the only place items are fetched because of a scan; no
  // item polling exists. The first render (no previous scan) must not fire it.
  const previousScanRef = useRef(null);
  useEffect(() => {
    const current = activeScan?.id || null;
    const previous = previousScanRef.current;
    previousScanRef.current = current;
    if (!previous || current) return;

    // The scan this page was watching has ended: one items read, then a notice.
    setScanOutcomeNotice(scanOutcome(latestRun));
    loadItems();
  }, [activeScan, latestRun, loadItems]);

  const latest = useMemo(
    () => buildLatestView(items, {
      language, minViews, maxAgeDays, sort, platform, category, region, showLowRelevance,
    }),
    [items, language, minViews, maxAgeDays, sort, platform, category, region, showLowRelevance],
  );
  const shortlistAll = useMemo(() => buildShortlistView(items, { sort }), [items, sort]);
  const shortlist = useMemo(
    () => buildShortlistView(items, { sort, platform: shortlistPlatform }),
    [items, sort, shortlistPlatform],
  );
  // The tab counts: reels that could be shown (not hidden) per platform, and the
  // shortlisted reels per platform. Counts ignore the other filters on purpose.
  const platformCounts = useMemo(
    () => countByPlatform(visibleItems(items)),
    [items],
  );
  const shortlistCounts = useMemo(
    () => ({ ...countByPlatform(shortlistAll), all: shortlistAll.length }),
    [shortlistAll],
  );
  // The category filter lists the categories the active platform's reels carry, plus
  // every configured one, so a chip never promises an empty result by surprise.
  const categoryOptions = useMemo(() => {
    const seen = new Map();
    for (const cat of categories) if (cat?.slug) seen.set(cat.slug, categoryLabel(cat.slug, categories));
    for (const item of items) {
      if (item.category && !seen.has(item.category)) {
        seen.set(item.category, categoryLabel(item.category, categories));
      }
    }
    return [...seen.entries()].map(([slug, label]) => ({ slug, label }));
  }, [categories, items]);
  const lowRelevanceCount = useMemo(
    () => items.filter((item) => platformOf(item) === platform
      && String(item.status || "new") !== "hidden"
      && isLowRelevance(item)).length,
    [items, platform],
  );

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
    // A new scan replaces the previous outcome: the notice belongs to the last one.
    setScanOutcomeNotice(null);
    try {
      const response = await fetch("/api/trends/scans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          platform,
          resultsPerSeed: platformResultsPerSeed(platform),
          resultsCap: platformResultsCap(platform),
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
      // Keep the POST's wake reason: the fresh queued row is not stale yet, so
      // the immediate GET correctly returns wake=null and must not erase it.
      await loadScanStatus({ preserveWake: true });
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
      activeScanIdRef.current = null;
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
  // Sources are per platform; an older response without the per-platform counts is a
  // TikTok-only answer, which is what `seedCount` has always meant.
  const platformSeedCount = seedCountByPlatform
    ? Number(seedCountByPlatform[platform]) || 0
    : platform === "tiktok"
      ? seedCount
      : 0;
  const noSources = platformSeedCount === 0;
  const scanDisabled = scanState.running || !workerEnabled || noSources || Boolean(activeScan);
  const scanTitle = !workerEnabled
    ? WORKER_OFF_MESSAGE
    : noSources
      ? NO_SOURCES_MESSAGE
      : activeScan
        ? "A scan is already queued or running."
        : undefined;
  const scanBanner = trendScanBanner({ active: activeScan, wake: scanWake });
  // A1: the progress card, from the row's REAL fields only. It is null when nothing
  // is active, which is also when the outcome notice (A2) is shown instead.
  const progressState = scanProgress(activeScan);
  const scanElapsed = activeScan ? elapsedSeconds(activeScan) : null;
  // A scan past the hard deadline cannot still be running (the worker is killed at
  // it), so the card says the worker stopped instead of claiming it is scanning.
  // Reuses the row's own timestamps: no extra request, no heartbeat read.
  const scanStalled = pastHardDeadline(activeScan);
  // The card's headline keeps the banner's vocabulary: Queued / Starting worker /
  // Running / "Queued - worker not started", with the collecting detail underneath
  // whenever the worker has reported a real count. A STALLED scan overrides it, so the
  // headline cannot say "Running" while the detail line says the worker stopped.
  const progressTitle = scanStalled
    ? "Worker stopped"
    : scanBanner
      ? String(scanBanner.title || "").replace(/\.$/, "")
      : progressState?.label;
  // The banner's own sentence for the state. Used verbatim so the card never claims
  // more than the row proves ("Queued" must not read "scanning TikTok").
  const bannerDetail = (banner) => (banner ? String(banner.text || "") : null);

  return (
    <div className={TR.shell}>
      <header className={TR.header}>
        <div>
          <h1 style={{ fontSize: "24px", fontWeight: "800", color: "#fff" }}>Trends</h1>
          <p className={TR.subtitle}>
            Trending reels worth borrowing for the shop. Scan, shortlist, replay.
          </p>
        </div>
        {tab === TRENDS_TAB_MUSIC ? null : (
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
        )}
      </header>

      {!workerEnabled ? (
        <PageNotice tone="info" icon={Info} testId="trends-worker-off">
          {WORKER_OFF_MESSAGE}
        </PageNotice>
      ) : null}

      {noSources && workerEnabled ? (
        <PageNotice tone="info" icon={Info} testId="trends-no-sources">
          {NO_SOURCES_MESSAGE}
        </PageNotice>
      ) : null}

      {scanState.message ? (
        <PageNotice tone="info" icon={Info} testId="trends-scan-notice">
          {scanState.message}
        </PageNotice>
      ) : null}

      {/* A2: what really happened once the scan stopped being active. The card maps
          the raw worker text to one human sentence; Details keeps the technical text. */}
      {!activeScan && scanOutcomeNotice ? (
        <ScanOutcomeCard
          outcome={scanOutcomeNotice}
          onDismiss={() => setScanOutcomeNotice(null)}
          // The same entry point as the Find New Reels button: confirm, then run.
          onRetry={() => setConfirmOpen(true)}
          retryDisabled={scanDisabled}
        />
      ) : null}

      {activeScan ? (
        <ScanProgressCard
          progress={progressState}
          // Keep the existing data-state vocabulary: queued / starting / running /
          // not_started, so every current test keeps its meaning.
          state={scanBanner?.state || "queued"}
          title={progressTitle}
          elapsedSec={scanElapsed}
          // The banner's own sentence for this state, so a QUEUED scan never claims
          // the worker is scanning. A running scan reports the generic line, which the
          // card replaces with the real collected count as soon as one arrives.
          wakeMessage={scanBanner ? bannerDetail(scanBanner) : null}
          showBannerDetail={Boolean(scanBanner)}
          stalled={scanStalled}
          stalledMessage={STALLED_SCAN_MESSAGE}
          // Cancel is offered for a QUEUED scan only: nothing has been spent yet.
          onCancel={activeScan.status === "queued" ? cancelScan : null}
          cancelBusy={cancelBusy}
        />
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
          count: entry.id === TRENDS_TAB_SHORTLIST ? shortlistAll.length + musicShortlistedCount : undefined,
        }))}
        active={tab}
        onChange={setTab}
      />

      {tab === TRENDS_TAB_MUSIC ? (
        <MusicTab music={music} workerEnabled={workerEnabled} />
      ) : tab === TRENDS_TAB_SHORTLIST && shortlistKind === SHORTLIST_KIND_MUSIC ? (
        <>
          <ShortlistKindTabs
            active={shortlistKind}
            counts={{ [SHORTLIST_KIND_REELS]: shortlistAll.length, [SHORTLIST_KIND_MUSIC]: musicShortlistedCount }}
            onChange={setShortlistKind}
          />
          <MusicShortlist music={music} />
        </>
      ) : (
        <>
          {tab === TRENDS_TAB_SHORTLIST ? (
            <ShortlistKindTabs
              active={shortlistKind}
              counts={{ [SHORTLIST_KIND_REELS]: shortlistAll.length, [SHORTLIST_KIND_MUSIC]: musicShortlistedCount }}
              onChange={setShortlistKind}
            />
          ) : null}
      {tab === TRENDS_TAB_LATEST ? (
        <PlatformTabs active={platform} counts={platformCounts} onChange={(next) => {
          setPlatform(next);
          setCategory("all");
        }} />
      ) : (
        <PlatformTabs
          includeAll
          active={shortlistPlatform}
          counts={shortlistCounts}
          onChange={setShortlistPlatform}
        />
      )}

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
        {/* Facebook gives no view count, so a views floor means nothing there. */}
        {platform !== "facebook" ? (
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
        ) : null}
        <div className={TR.filterGroup}>
          <span className={TR.filterLabel}>AGE</span>
          <select
            className={TR.select}
            value={maxAgeDays}
            onChange={(event) => setMaxAgeDays(Number(event.target.value) || defaultAgeFor(platform))}
            aria-label="Maximum age"
            data-testid="trends-max-age"
          >
            {ageOptionsFor(platform).map((option) => (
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
        {tab === TRENDS_TAB_LATEST ? (
          <>
            <div className={TR.filterGroup}>
              <span className={TR.filterLabel}>CATEGORY</span>
              <select
                className={TR.select}
                value={category}
                onChange={(event) => setCategory(event.target.value)}
                aria-label="Filter by category"
                data-testid="trends-category"
              >
                <option value="all">All categories</option>
                {categoryOptions.map((option) => (
                  <option key={option.slug} value={option.slug}>{option.label}</option>
                ))}
                <option value="none">Not categorised</option>
              </select>
            </div>
            <div className={TR.filterGroup}>
              <span className={TR.filterLabel}>REGION</span>
              <div className="tr-segmented" role="group" aria-label="Region" data-testid="trends-region">
                {REGION_FILTERS.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={region === option.id}
                    onClick={() => setRegion(option.id)}
                    data-testid={`trends-region-${option.id}`}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>
            <label className="tr-toggle" title="Reels that barely match any category. Hidden by default, never deleted.">
              <input
                type="checkbox"
                checked={showLowRelevance}
                onChange={(event) => setShowLowRelevance(event.target.checked)}
                data-testid="trends-show-low"
              />
              Show low relevance{lowRelevanceCount ? ` (${lowRelevanceCount})` : ""}
            </label>
          </>
        ) : null}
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
            ? `No trends match these filters yet on ${PLATFORM_LABELS[platform]}. Run a scan or relax the filters.`
            : shortlistAll.length > 0
              ? "Nothing shortlisted from this platform yet."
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
                categories={categories}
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
                        <ExternalLink size={13} /> {PLATFORM_LABELS[platformOf(item)]}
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
              categories={categories}
              onOpen={() => setSelected(item)}
              onPlay={() => setPlayerItem(item)}
              onPatch={(patch) => patchItem(item.video_id, patch).catch(() => {})}
              onRetry={() => retryVideo(item).catch(() => {})}
              onUnshortlist={() => setUnshortlistTarget(item)}
            />
          ))}
        </div>
      )}

        </>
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
        // A5: the saved-copy popup now carries the same chips and the same
        // Shortlist / Not relevant decisions as the live popup, through the SAME
        // page handlers (no second implementation).
        <TrendPlayer
          item={items.find((row) => row.video_id === playerItem.video_id) || playerItem}
          workerEnabled={workerEnabled}
          busy={busyIds.has(playerItem.video_id)}
          onClose={() => setPlayerItem(null)}
          onRetry={() => {
            retryVideo(playerItem).catch(() => {});
            setPlayerItem(null);
          }}
          onExpired={(item) => mergeItem({ ...item, video_status: "expired" })}
          onShortlist={handleShortlist}
          onUnshortlist={unshortlist}
          onHide={async (item) => {
            setPlayerItem(null);
            await handleHide(item);
          }}
        />
      ) : null}

      {confirmOpen ? (
        <ScanConfirmDialog
          platform={platform}
          seedCount={platformSeedCount}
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

function ScanConfirmDialog({ platform = "tiktok", seedCount, onCancel, onConfirm }) {
  const { panelRef, onOverlayClick } = useTrendsDialog(true, onCancel);
  // With no sources the requested result count is 0, so the estimate is $0.000 — never
  // NaN, which is what `Math.min(0, cap) || cap` used to produce by falling back to
  // the full cap for a zero and quoting a price for a scan that cannot run.
  const requested = Math.min(Number(seedCount || 0) * platformResultsPerSeed(platform), platformResultsCap(platform));
  const estimate = estimatedScanCost(requested, platformCostPerResult(platform));
  const isYoutube = platform === "youtube";
  const platformLabel = PLATFORM_LABELS[platform] || "TikTok";
  // Facebook search is not date-sorted, so its scan keeps reels up to a year old.
  const windowDays = platform === "facebook" ? FACEBOOK_WINDOW_DAYS : DEFAULT_WINDOW_DAYS;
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
        <h2>{isYoutube ? "Scan YouTube for new Shorts?" : `Scan ${platformLabel} for new reels?`}</h2>
        <p>
          {isYoutube
            ? "This runs the YouTube searches and trending charts across every active source"
            : `This runs the ${platformLabel} search across every active source`}
          {" "}and keeps reels from the last {windowDays} days.
        </p>
        {isYoutube ? (
          <p className="tr-confirm-estimate" data-testid="trends-estimate-free">
            Cost: <strong>$0.000</strong>{" "}
            <span>(uses free YouTube API quota, not money)</span>
          </p>
        ) : (
          <p className="tr-confirm-estimate" data-testid="trends-estimate">
            Estimated cost: <strong>${estimate.toFixed(3)}</strong>{" "}
            <span>(estimate only; the run records the real Apify cost)</span>
          </p>
        )}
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
        <p className="tr-confirm-caption" title={decodeUnicodeEscapes(item.caption)}>
          {decodeUnicodeEscapes(item.caption) || "No caption"}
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

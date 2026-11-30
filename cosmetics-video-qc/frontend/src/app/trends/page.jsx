"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  Clock,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Flame,
  Heart,
  History,
  Loader2,
  Play,
  RefreshCw,
  Sparkles,
  TrendingUp,
  X,
} from "lucide-react";

import TrendsTabBar from "./TabBar";
import { useTrendsDialog } from "./useTrendsDialog";
import { TR } from "./theme";
import {
  DEFAULT_COST_PER_RESULT_USD,
  DEFAULT_MIN_VIEWS,
  DEFAULT_RESULTS_CAP,
  DEFAULT_RESULTS_PER_SEED,
  AGE_OPTIONS,
  DEFAULT_WINDOW_DAYS,
  FORMAT_TAGS,
  LANGUAGE_OPTIONS,
  SORT_LABELS,
  SORT_KEYS,
  TRENDS_TAB_LATEST,
  TRENDS_TAB_SHORTLIST,
  VIDEO_STATUS,
  estimatedScanCost,
} from "@/lib/trends/constants.js";
import { buildLatestView, buildShortlistView } from "@/lib/trends/list.js";
import {
  formatCount,
  formatOutlier,
  formatShareRate,
  initialsFor,
  avatarHue,
  postedAgo,
  videoStatusTone,
} from "@/lib/trends/format.js";

const TABS = [
  { id: TRENDS_TAB_LATEST, label: "Latest Trends", icon: Flame },
  { id: TRENDS_TAB_SHORTLIST, label: "Shortlist", icon: History },
];

const STATUS_ICONS = {
  check: Check,
  alert: AlertCircle,
  clock: Clock,
  loader: Loader2,
  download: Download,
};

/** Shown, not thrown, while this deployment has no worker that can run a scan. */
const WORKER_OFF_MESSAGE =
  "Trends saving is not switched on in this deployment yet. Browsing works; scanning, saving and retrying start after the worker update.";

/** The TikTok embed URL for a video id. No other host is ever framed. */
export function embedUrl(videoId) {
  return `https://www.tiktok.com/embed/v2/${encodeURIComponent(videoId)}`;
}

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
  const [scanState, setScanState] = useState({ running: false, message: null });
  const [busyIds, setBusyIds] = useState(() => new Set());

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [itemsResponse, estimateResponse] = await Promise.all([
        fetch("/api/trends/items", { cache: "no-store" }),
        fetch("/api/trends/scans/estimate", { cache: "no-store" }),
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
  }, []);

  useEffect(() => {
    load();
  }, [load]);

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

  const shortlistItem = useCallback(async (item) => {
    const response = await fetch("/api/trends/shortlist", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ videoId: item.video_id }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || "Could not shortlist the video");
    setItems((prev) => prev.map((row) => (
      row.video_id === item.video_id ? { ...row, ...body.item } : row
    )));
    return body;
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
      if (!response.ok) throw new Error(body.error || "Could not start the scan");
      setScanState({ running: false, message: "Scan queued. New trends appear as it finishes." });
    } catch (err) {
      setScanState({ running: false, message: err.message || "Could not start the scan" });
    }
  }

  const activeItems = tab === TRENDS_TAB_LATEST ? latest : shortlist;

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
          disabled={scanState.running || !workerEnabled}
          title={workerEnabled ? undefined : WORKER_OFF_MESSAGE}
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

      {scanState.message ? (
        <div className={TR.notice} role="status" data-testid="trends-scan-notice">
          {scanState.message}
        </div>
      ) : null}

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
          {activeItems.map((item) => (
            <TrendCard
              key={item.video_id}
              item={item}
              busy={busyIds.has(item.video_id)}
              workerEnabled={workerEnabled}
              onOpen={() => setSelected(item)}
              onShortlist={() => shortlistItem(item).catch(() => {})}
              onHide={() => patchItem(item.video_id, { status: "hidden" }).catch(() => {})}
            />
          ))}
        </div>
      ) : (
        <div className={TR.shortlistList} data-testid="trends-shortlist">
          {activeItems.map((item) => (
            <ShortlistRow
              key={item.video_id}
              item={item}
              busy={busyIds.has(item.video_id)}
              workerEnabled={workerEnabled}
              onOpen={() => setSelected(item)}
              onPatch={(patch) => patchItem(item.video_id, patch).catch(() => {})}
            />
          ))}
        </div>
      )}

      {selected ? (
        <TrendPlayer item={selected} onClose={() => setSelected(null)} />
      ) : null}

      {confirmOpen ? (
        <ScanConfirmDialog
          seedCount={seedCount}
          onCancel={() => setConfirmOpen(false)}
          onConfirm={runScan}
        />
      ) : null}
    </div>
  );
}

function TrendCard({ item, busy, workerEnabled, onOpen, onShortlist, onHide }) {
  const outlier = formatOutlier(item.outlier);
  const share = formatShareRate(item.share_rate);
  const shortlisted = String(item.status || "") === "shortlisted";
  return (
    <article className={TR.card} role="listitem">
      <button
        type="button"
        className={TR.coverWrap}
        onClick={onOpen}
        aria-label={`Open ${item.caption || "this reel"}`}
        data-testid={`trend-card-${item.video_id}`}
      >
        {item.cover_url ? (
          <img className={TR.cover} src={item.cover_url} alt="" loading="lazy" />
        ) : (
          <div className={TR.cover} aria-hidden="true" />
        )}
        <span className={TR.likes}>
          <Heart size={12} /> {formatCount(item.likes)}
        </span>
        <span className="tr-play" aria-hidden="true"><Play size={20} fill="#fff" /></span>
      </button>

      <p className={TR.caption} title={item.caption || ""}>{item.caption || "No caption"}</p>

      <div className={TR.creatorRow}>
        <span
          className={TR.avatar}
          style={{ background: `hsl(${avatarHue(item.creator_name)} 60% 32%)` }}
          aria-hidden="true"
        >
          {initialsFor(item.creator_name)}
        </span>
        <span className={TR.creatorName}>{item.creator_name || "Unknown creator"}</span>
        <span className={TR.posted}>{postedAgo(item.posted_at)}</span>
      </div>

      <div className={TR.chipRow}>
        {outlier ? <span className={TR.chipStrong}>{outlier} outlier</span> : null}
        {share ? <span className={TR.chip}>{share} share rate</span> : null}
        <span className={TR.chip}>{formatCount(item.views)} views</span>
      </div>

      <div className="tr-actions">
        <button
          type="button"
          className={TR.smallButton}
          onClick={onShortlist}
          disabled={busy || shortlisted || !workerEnabled}
          title={workerEnabled ? undefined : WORKER_OFF_MESSAGE}
          data-testid="trends-shortlist-button"
        >
          {shortlisted ? <Check size={13} /> : <Download size={13} />}
          {shortlisted ? "Shortlisted" : "Shortlist"}
        </button>
        <button type="button" className={TR.smallButton} onClick={onHide} disabled={busy}>
          <EyeOff size={13} /> Not relevant
        </button>
        {item.link ? (
          <a className={TR.smallButton} href={item.link} target="_blank" rel="noreferrer noopener">
            <ExternalLink size={13} /> TikTok
          </a>
        ) : null}
      </div>
    </article>
  );
}

function ShortlistRow({ item, busy, workerEnabled, onOpen, onPatch }) {
  const [note, setNote] = useState(item.note || "");
  const [playing, setPlaying] = useState(false);
  const [playError, setPlayError] = useState(null);
  const [videoUrl, setVideoUrl] = useState(null);
  const tone = videoStatusTone(item.video_status);
  const StatusIcon = STATUS_ICONS[tone.icon] || Clock;

  useEffect(() => {
    setNote(item.note || "");
  }, [item.note]);

  async function play() {
    setPlayError(null);
    try {
      const response = await fetch("/api/trends/play", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoId: item.video_id }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not play the saved video");
      setVideoUrl(body.url);
      setPlaying(true);
    } catch (err) {
      setPlayError(err.message || "Could not play the saved video");
    }
  }

  return (
    <div className={TR.shortlistRow} data-testid={`shortlist-${item.video_id}`}>
      <button type="button" className="tr-shortlist-cover" onClick={onOpen} aria-label="Open reel">
        {item.cover_url ? <img src={item.cover_url} alt="" loading="lazy" /> : <div />}
      </button>

      <div className="tr-shortlist-main">
        <p className={TR.caption} title={item.caption || ""}>{item.caption || "No caption"}</p>
        <div className={TR.creatorRow}>
          <span
            className={TR.avatar}
            style={{ background: `hsl(${avatarHue(item.creator_name)} 60% 32%)` }}
            aria-hidden="true"
          >
            {initialsFor(item.creator_name)}
          </span>
          <span className={TR.creatorName}>{item.creator_name || "Unknown creator"}</span>
          <span className={TR.posted}>{postedAgo(item.posted_at)}</span>
        </div>

        <div className={TR.chipRow}>
          <span className={TR.badge} data-tone={tone.tone} data-testid="shortlist-video-status">
            <StatusIcon size={12} className={tone.icon === "loader" ? "animate-spin" : undefined} />
            {tone.label}
          </span>
          {item.expires_at ? (
            <span className={TR.chip}>Expires {new Date(item.expires_at).toLocaleDateString()}</span>
          ) : null}
        </div>

        {playing && videoUrl ? (
          <video className={TR.videoPlayer} src={videoUrl} controls autoPlay playsInline />
        ) : null}
        {playError ? <p className="tr-inline-error">{playError}</p> : null}

        <label className="tr-note-label">
          <span>How we&apos;d adapt it</span>
          <input
            className={TR.input}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            onBlur={() => onPatch({ note })}
            placeholder="e.g. our own counter, two clients, one punchline"
            maxLength={280}
            data-testid="shortlist-note"
          />
        </label>

        <div className="tr-shortlist-tags">
          <select
            className={TR.select}
            value={item.format_tag || ""}
            onChange={(event) => onPatch({ formatTag: event.target.value || null })}
            aria-label="Format tag"
            data-testid="shortlist-format"
          >
            <option value="">No format</option>
            {FORMAT_TAGS.map((tag) => (
              <option key={tag.id} value={tag.id}>{tag.label}</option>
            ))}
          </select>
        </div>

        <div className="tr-actions">
          {item.video_status === VIDEO_STATUS.SAVED ? (
            <button
              type="button"
              className={TR.smallButton}
              onClick={play}
              disabled={busy || !workerEnabled}
              title={workerEnabled ? undefined : WORKER_OFF_MESSAGE}
            >
              <Play size={13} /> Play saved
            </button>
          ) : null}
          {item.video_status === VIDEO_STATUS.EXPIRED || item.video_status === VIDEO_STATUS.FAILED ? (
            <button
              type="button"
              className={TR.smallButton}
              onClick={() => fetch("/api/trends/video/retry", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ videoId: item.video_id }),
              }).catch(() => {})}
              disabled={busy || !workerEnabled}
              title={workerEnabled ? undefined : WORKER_OFF_MESSAGE}
              data-testid="trends-retry-button"
            >
              <Download size={13} /> Re-download
            </button>
          ) : null}
          {item.link ? (
            <a className={TR.smallButton} href={item.link} target="_blank" rel="noreferrer noopener">
              <ExternalLink size={13} /> Open on TikTok
            </a>
          ) : null}
          <button
            type="button"
            className={TR.smallButton}
            onClick={() => onPatch({ status: "new" })}
            disabled={busy}
          >
            <Eye size={13} /> Back to trends
          </button>
        </div>
      </div>
    </div>
  );
}

function TrendPlayer({ item, onClose }) {
  const { panelRef, onOverlayClick } = useTrendsDialog(true, onClose);
  return (
    <div className={TR.modalOverlay} role="presentation" onClick={onOverlayClick}>
      <div
        ref={panelRef}
        className={TR.modalPanel}
        role="dialog"
        aria-modal="true"
        aria-label={item.caption || "Trend reel"}
        tabIndex={-1}
      >
        <button type="button" className="tr-modal-close" onClick={onClose} aria-label="Close">
          <X size={18} />
        </button>
        <div className={TR.modalFrame}>
          <iframe
            src={embedUrl(item.video_id)}
            title={item.caption || "TikTok reel"}
            allow="autoplay; encrypted-media; picture-in-picture"
            allowFullScreen
            data-testid="trends-embed"
          />
        </div>
        <div className={TR.modalSide}>
          <p className={TR.caption}>{item.caption || "No caption"}</p>
          <div className={TR.creatorRow}>
            <span
              className={TR.avatar}
              style={{ background: `hsl(${avatarHue(item.creator_name)} 60% 32%)` }}
              aria-hidden="true"
            >
              {initialsFor(item.creator_name)}
            </span>
            <span className={TR.creatorName}>{item.creator_name || "Unknown creator"}</span>
          </div>
          <div className={TR.chipRow}>
            <span className={TR.chip}>{formatCount(item.views)} views</span>
            <span className={TR.chip}>{formatCount(item.likes)} likes</span>
            {formatShareRate(item.share_rate) ? (
              <span className={TR.chip}>{formatShareRate(item.share_rate)} share rate</span>
            ) : null}
          </div>
          {item.link ? (
            <a className={TR.ghostButton} href={item.link} target="_blank" rel="noreferrer noopener">
              <ExternalLink size={14} /> Open on TikTok
            </a>
          ) : null}
          <p className={TR.subtitle}>
            If the player is blocked, use Open on TikTok.
          </p>
        </div>
      </div>
    </div>
  );
}

function ScanConfirmDialog({ seedCount, onCancel, onConfirm }) {
  const { panelRef, onOverlayClick } = useTrendsDialog(true, onCancel);
  const estimate = estimatedScanCost(
    Math.min(Number(seedCount || 0) * DEFAULT_RESULTS_PER_SEED, DEFAULT_RESULTS_CAP) || DEFAULT_RESULTS_CAP,
    DEFAULT_COST_PER_RESULT_USD,
  );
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

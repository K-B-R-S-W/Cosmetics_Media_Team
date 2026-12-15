"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Clock, EyeOff, RefreshCw, Undo2 } from "lucide-react";

import { formatCompact } from "@/lib/leaderboard";
import { formatDelta, formatGrowthCount } from "@/lib/postGrowth";
import { postImageCandidates } from "@/lib/postMedia";
import { sharedGrowthMax } from "@/lib/sparklineScale";
import Sparkline from "./Sparkline";
import GrowthDialog from "./GrowthDialog";

/**
 * P13 — the Post Growth tracker that replaces the dead "Awaiting Post Actuals" box.
 *
 * It reads `/api/dashboard/growth` (top movers per window) and the per-post history for
 * the chart, and it can queue the watchlist refresh — the only button that spends money,
 * and it always says what it will cost before it runs.
 */
const METRICS = ["views", "likes", "comments", "shares"];
const WINDOWS = ["7", "30"];
const STALE_READING_MS = 14 * 24 * 3600 * 1000;
const DEFAULT_LIMIT = 10;
const EXPANDED_LIMIT = 30;

function formatShortDayMonth(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", timeZone: "Asia/Colombo" });
}

function spanLabel(mover, windowDays) {
  if (!mover.fromAt || !mover.toAt) return null;
  const ms = new Date(mover.toAt).getTime() - new Date(mover.fromAt).getTime();
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const days = ms / (24 * 3600 * 1000);
  const formatted = days < 10 ? days.toFixed(1) : String(Math.round(days));
  const win = Number(windowDays);
  const shorter = Number.isFinite(win) && days < win - 0.5;
  return shorter ? `over ${formatted} days (shorter than ${win}d window)` : `over ${formatted} days`;
}

function staleReadingLabel(toAt) {
  if (!toAt) return null;
  const ms = new Date(toAt).getTime();
  if (!Number.isFinite(ms)) return null;
  if (Date.now() - ms <= STALE_READING_MS) return null;
  const label = formatShortDayMonth(toAt);
  return label ? `last read ${label}` : null;
}

function rangeBadgeStyle(position) {
  if (position === "within range") return { color: "#34d399", borderColor: "rgba(52,211,153,0.35)" };
  if (position === "above") return { color: "#a5f3fc", borderColor: "rgba(34,211,238,0.4)" };
  if (position === "below") return { color: "#fcd34d", borderColor: "rgba(251,191,36,0.35)" };
  return { color: "var(--text-muted)", borderColor: "var(--border-subtle)" };
}

function chipStyle(active) {
  return {
    fontSize: "10px", fontWeight: 700, padding: "3px 8px", borderRadius: "999px", cursor: "pointer", whiteSpace: "nowrap",
    background: active ? "rgba(34,211,238,0.16)" : "transparent",
    border: `1px solid ${active ? "rgba(34,211,238,0.4)" : "var(--border-subtle)"}`,
    color: active ? "#a5f3fc" : "var(--text-muted)",
  };
}

function growthX(from, to) {
  if (from === null || to === null || from <= 0) return "--";
  const ratio = to / from;
  return `x${ratio.toLocaleString("en-US", { maximumFractionDigits: ratio >= 100 ? 0 : 1 })}`;
}

function perDay(mover) {
  if (mover.absolute === null || !mover.fromAt || !mover.toAt) return "--";
  const days = (new Date(mover.toAt).getTime() - new Date(mover.fromAt).getTime()) / (24 * 3600 * 1000);
  if (!Number.isFinite(days) || days <= 0) return "--";
  return `${formatCompact(mover.absolute / days)}/day`;
}

/**
 * P-IMG: the small row poster. The presigned cached copy is tried first, then the live
 * platform URL, then the existing platform chip. A dead CDN link never leaves a broken
 * image box (and never an empty slot) in the Post Growth list.
 */
function GrowthThumbnail({ mover }) {
  const [failed, setFailed] = useState([]);
  const cached = mover.cachedThumbnailUrl || null;
  const live = mover.liveThumbnailUrl || mover.thumbnailUrl || null;
  const candidates = postImageCandidates(
    { previewCacheUrl: cached, thumbnailUrl: live },
    { thumbnailOnly: true },
  );
  const current = candidates.find((entry) => !failed.includes(entry.url)) || null;
  if (current) {
    return (
      <img
        src={current.url}
        alt=""
        width={30}
        height={38}
        data-testid="growth-thumb"
        data-media-source={current.source}
        onError={() => setFailed((previous) => (
          previous.includes(current.url) ? previous : [...previous, current.url]
        ))}
        style={{ width: "30px", height: "38px", objectFit: "cover", borderRadius: "6px", border: "1px solid var(--border-subtle)" }}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      data-testid="growth-media-placeholder"
      style={{ width: "30px", height: "38px", borderRadius: "6px", background: "rgba(34,211,238,0.12)", border: "1px solid rgba(34,211,238,0.25)", display: "grid", placeItems: "center", fontSize: "9px", fontWeight: "800", color: "#a5f3fc" }}
    >
      {String(mover.platform || "?").slice(0, 2).toUpperCase()}
    </span>
  );
}

export default function GrowthTracker({ meta = {}, onOpenDiagnostics }) {
  const [activeTab, setActiveTab] = useState("competitor");
  const [metric, setMetric] = useState("likes");
  const [windowDays, setWindowDays] = useState("7");
  const [growth, setGrowth] = useState({ windows: {}, postsWithHistory: 0 });
  const [linkedPosts, setLinkedPosts] = useState([]);
  const [linkedLoaded, setLinkedLoaded] = useState(false);
  const [caps, setCaps] = useState({ maxItems: 30, maxUsd: 0.25 });
  const [refresh, setRefresh] = useState({ state: "idle", lastFinishedAt: null, lastRefreshedAt: meta.asOf || null, error: null, runId: null });
  const [openMover, setOpenMover] = useState(null);
  const [openLinked, setOpenLinked] = useState(null);
  const [history, setHistory] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const [trackedOnly, setTrackedOnly] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [hideError, setHideError] = useState(null);

  const rowLimit = expanded ? EXPANDED_LIMIT : DEFAULT_LIMIT;

  const load = useCallback(async () => {
    try {
      const query = new URLSearchParams({ metric, limit: String(rowLimit) });
      if (trackedOnly) query.set("tracked", "1");
      if (showHidden) query.set("hidden", "1");
      const response = await fetch(`/api/dashboard/growth?${query.toString()}`);
      if (response.ok) setGrowth(await response.json());
    } catch (_) {
      // Keep the last numbers rather than blanking the card.
    }
  }, [metric, rowLimit, trackedOnly, showHidden]);

  // Hide (or restore) one post. Non-destructive: it only writes a marker row.
  const setPostHidden = async (mover, hide) => {
    setHideError(null);
    try {
      const response = await fetch("/api/dashboard/growth/hide", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ postId: mover.postId, hide }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || "Could not update the list");
      await load();
    } catch (error) {
      setHideError(error.message);
    }
  };

  const loadLinked = useCallback(async () => {
    try {
      const response = await fetch("/api/dashboard/linked-posts");
      if (response.ok) {
        const json = await response.json();
        setLinkedPosts(Array.isArray(json.posts) ? json.posts : []);
      }
    } catch (_) {
    } finally {
      setLinkedLoaded(true);
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (activeTab === "linked" && !linkedLoaded) {
      loadLinked();
    }
  }, [activeTab, linkedLoaded, loadLinked]);

  useEffect(() => {
    fetch("/api/competitors/posts/refresh")
      .then((response) => (response.ok ? response.json() : null))
      .then((json) => { if (json) setCaps({ maxItems: json.maxItems, maxUsd: json.maxUsd }); })
      .catch(() => {});
  }, []);

  const movers = useMemo(() => growth?.windows?.[windowDays] || [], [growth, windowDays]);
  const shownMovers = movers;
  const [compAtBottom, setCompAtBottom] = useState(false);
  const [linkedAtBottom, setLinkedAtBottom] = useState(false);
  const handleListScroll = (setter) => (e) => {
    const el = e.currentTarget;
    setter(el.scrollTop + el.clientHeight >= el.scrollHeight - 4);
  };
  // One shared log-growth axis for every line in this list, so a small mover is visibly
  // flatter than a large one and one extreme post does not flatten the rest.
  const sparklineScale = useMemo(
    () => ({ mode: "growth", max: sharedGrowthMax(shownMovers.map((mover) => mover.sparkline)) }),
    [shownMovers],
  );

  const openHistory = async (mover) => {
    setOpenMover(mover);
    setHistory(null);
    try {
      const response = await fetch(`/api/competitors/posts/${encodeURIComponent(mover.postId)}/history`);
      const json = await response.json();
      setHistory({ snapshots: json.snapshots || [], error: json.error || null });
    } catch (error) {
      setHistory({ snapshots: [], error: error.message });
    }
  };

  const startRefresh = async () => {
    setConfirming(false);
    setRefresh((previous) => ({ ...previous, state: "running", error: null }));
    try {
      const response = await fetch("/api/competitors/posts/refresh", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
      const json = await response.json();
      if (!response.ok) {
        setRefresh((previous) => ({ ...previous, state: "error", error: json.error || "Refresh could not start" }));
        return;
      }
      setRefresh((previous) => ({ ...previous, state: "running", runId: json.runId }));

      // Poll the same run row the backend claims, exactly like Check progress does.
      const deadline = Date.now() + 150_000;
      const poll = async () => {
        try {
          const res = await fetch(`/api/competitors/check/${json.runId}`);
          const run = res.ok ? await res.json() : null;
          const status = run?.run?.status || run?.status;
          if (status === "completed" || status === "failed" || status === "refused") {
            setRefresh({ state: status, runId: json.runId, error: status === "completed" ? null : run?.run?.error_message || null, lastFinishedAt: new Date().toISOString(), lastRefreshedAt: new Date().toISOString() });
            load();
            return;
          }
        } catch (_) {}
        if (Date.now() < deadline) setTimeout(poll, 3000);
        else setRefresh((previous) => ({ ...previous, state: "timeout" }));
      };
      setTimeout(poll, 2500);
    } catch (error) {
      setRefresh((previous) => ({ ...previous, state: "error", error: error.message }));
    }
  };

  const hasHistory = (growth?.postsWithHistory || 0) > 0 && shownMovers.length > 0;
  const totalWithHistory = growth?.totalWithHistory ?? growth?.postsWithHistory ?? 0;
  const refreshRunning = refresh.state === "running";
  const lastRefreshed = refresh.lastRefreshedAt || meta.asOf || null;

  return (
    <div data-testid="growth-tracker" style={{ marginTop: "16px" }}>
      <div
        data-testid="growth-header-row"
        style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px", flexWrap: "wrap" }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap", minWidth: 0 }}>
          <p style={{ fontSize: "12px", fontWeight: "800", color: "#fff", display: "flex", alignItems: "center", gap: "5px", whiteSpace: "nowrap" }}>
            <ArrowUpRight size={14} color="#22d3ee" /> Post Growth
          </p>
          <div role="tablist" aria-label="Post growth source" style={{ display: "inline-flex", gap: "2px", padding: "2px", borderRadius: "6px", background: "rgba(0,0,0,0.28)", border: "1px solid var(--border-subtle)" }}>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "competitor"}
              data-testid="growth-tab-competitor"
              onClick={() => setActiveTab("competitor")}
              style={{
                fontSize: "10px", fontWeight: "700", padding: "3px 7px", borderRadius: "4px", border: "none", cursor: "pointer", whiteSpace: "nowrap",
                background: activeTab === "competitor" ? "rgba(34,211,238,0.18)" : "transparent",
                color: activeTab === "competitor" ? "#a5f3fc" : "var(--text-muted)",
              }}
            >
              Competitor posts
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "linked"}
              data-testid="growth-tab-linked"
              onClick={() => setActiveTab("linked")}
              style={{
                fontSize: "10px", fontWeight: "700", padding: "3px 7px", borderRadius: "4px", border: "none", cursor: "pointer", whiteSpace: "nowrap",
                background: activeTab === "linked" ? "rgba(34,211,238,0.18)" : "transparent",
                color: activeTab === "linked" ? "#a5f3fc" : "var(--text-muted)",
              }}
            >
              Our linked posts
            </button>
          </div>
        </div>
        {activeTab === "competitor" && (
          <button
            type="button"
            onClick={() => setConfirming(true)}
            disabled={refreshRunning}
            data-testid="refresh-metrics"
            style={{
              fontSize: "10px", fontWeight: "700", display: "inline-flex", alignItems: "center", gap: "4px", whiteSpace: "nowrap",
              padding: "4px 8px", borderRadius: "6px", cursor: refreshRunning ? "not-allowed" : "pointer",
              background: "rgba(34,211,238,0.12)", border: "1px solid rgba(34,211,238,0.35)",
              color: refreshRunning ? "var(--text-muted)" : "#a5f3fc", opacity: refreshRunning ? 0.7 : 1,
            }}
          >
            <RefreshCw size={11} /> {refreshRunning ? "Refreshing..." : "Refresh metrics"}
          </button>
        )}
      </div>

      {activeTab === "linked" ? (
        <div data-testid="growth-linked-panel" style={{ marginTop: "10px" }}>
          {linkedLoaded && linkedPosts.length === 0 ? (
            <p data-testid="growth-linked-empty" style={{ marginTop: "14px", fontSize: "11px", color: "var(--text-muted)" }}>
              No linked posts yet. Link a published post from an Analyzer report.
            </p>
          ) : (
            <div style={{ position: "relative" }}>
              <div
                data-testid="growth-linked-scroll"
                className="growth-scroll-list growth-scroll-linked"
                onScroll={handleListScroll(setLinkedAtBottom)}
                style={{ display: "flex", flexDirection: "column", gap: "6px" }}
              >
                {linkedPosts.map((post) => {
                  const dateLabel = formatShortDayMonth(post.createdAt || post.postLinkedAt);
                  const hasForecast = Number.isFinite(post.p25) && Number.isFinite(post.p75);
                  return (
                    <button
                      key={post.id}
                      type="button"
                      data-testid="growth-linked-row"
                      onClick={() => setOpenLinked(post)}
                      style={{
                        display: "flex", flexDirection: "column", gap: "4px",
                        padding: "8px 10px", borderRadius: "8px", cursor: "pointer", textAlign: "left",
                        background: "rgba(255,255,255,0.03)", border: "1px solid var(--border-subtle)", color: "inherit",
                        flexShrink: 0,
                      }}
                    >
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: "6px", minWidth: 0 }}>
                          <span style={{ fontSize: "9px", fontWeight: "800", textTransform: "uppercase", padding: "1px 6px", borderRadius: "999px", background: "rgba(34,211,238,0.12)", border: "1px solid rgba(34,211,238,0.3)", color: "#a5f3fc" }}>
                            {post.platform}
                          </span>
                          <span style={{ fontSize: "11px", fontWeight: "700", color: "#fff", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {post.filename}
                          </span>
                          {dateLabel && <span style={{ fontSize: "10px", color: "var(--text-muted)", whiteSpace: "nowrap" }}>· {dateLabel}</span>}
                        </div>
                        <span style={{ fontSize: "10px", color: "var(--text-secondary)", whiteSpace: "nowrap" }}>
                          {hasForecast ? `Forecast ${formatCompact(post.p25)} – ${formatCompact(post.p75)}` : "No forecast range"}
                        </span>
                      </div>
                      {!post.autoTracked ? (
                        <span data-testid="growth-linked-untracked" style={{ fontSize: "10px", color: "var(--text-muted)" }}>
                          Linked - not tracked automatically
                        </span>
                      ) : (
                        <div style={{ display: "flex", gap: "5px", flexWrap: "wrap" }}>
                          {["24h", "72h", "7d", "30d"].map((cp) => {
                            const entry = post.checkpoints?.[cp];
                            const style = rangeBadgeStyle(entry?.rangePosition);
                            return (
                              <span
                                key={cp}
                                data-testid={`growth-linked-chip-${cp}`}
                                style={{ fontSize: "9px", padding: "1px 6px", borderRadius: "999px", border: `1px solid ${style.borderColor}`, color: style.color, whiteSpace: "nowrap" }}
                              >
                                {cp} {entry && entry.views != null ? `${formatCompact(entry.views)}${entry.rangePosition ? ` · ${entry.rangePosition}` : ""}` : "--"}
                              </span>
                            );
                          })}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
              {linkedPosts.length > 3 && !linkedAtBottom && (
                <div data-testid="growth-linked-scroll-fade" className="growth-scroll-fade" aria-hidden="true" />
              )}
            </div>
          )}
        </div>
      ) : (
      <>

      {confirming && (
        <div data-testid="refresh-confirm" style={{ marginTop: "8px", padding: "10px", borderRadius: "8px", border: "1px solid rgba(34,211,238,0.35)", background: "rgba(34,211,238,0.06)", fontSize: "11px", color: "#a5f3fc" }}>
          <p>Re-checks {caps.maxItems} watched posts, up to ~2 min, capped at ${Number(caps.maxUsd).toFixed(2)}.</p>
          <div style={{ display: "flex", gap: "8px", marginTop: "8px" }}>
            <button type="button" onClick={startRefresh} data-testid="refresh-confirm-yes" style={{ padding: "5px 10px", borderRadius: "6px", background: "rgba(34,211,238,0.2)", border: "1px solid rgba(34,211,238,0.5)", color: "#e0f2fe", fontSize: "11px", fontWeight: "700", cursor: "pointer" }}>
              Start refresh
            </button>
            <button type="button" onClick={() => setConfirming(false)} style={{ padding: "5px 10px", borderRadius: "6px", background: "transparent", border: "1px solid var(--border-subtle)", color: "var(--text-muted)", fontSize: "11px", cursor: "pointer" }}>
              Cancel
            </button>
          </div>
        </div>
      )}

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", marginTop: "10px", flexWrap: "wrap" }}>
        <p data-testid="growth-status" style={{ fontSize: "11px", color: "var(--text-secondary)", marginTop: "8px" }}>
          {totalWithHistory > 0
            ? `${showHidden ? "Hidden: " : ""}${totalWithHistory}${growth.capped ? "+" : ""} post${totalWithHistory === 1 ? " has" : "s have"} 2+ readings${trackedOnly ? " on your watchlist" : ""}; showing the top ${Math.min(shownMovers.length, totalWithHistory)} movers. Growth updates after the next scan or refresh.`
            : "No tracked post has 2+ readings yet; growth appears after the next scan or refresh."}
        </p>
        <div style={{ display: "flex", gap: "4px" }}>
          {METRICS.map((key) => (
            <button key={key} type="button" onClick={() => setMetric(key)} aria-pressed={metric === key} data-testid={`growth-metric-${key}`}
              style={{ fontSize: "10px", fontWeight: "700", padding: "3px 7px", borderRadius: "6px", textTransform: "capitalize", cursor: "pointer", background: metric === key ? "rgba(34,211,238,0.16)" : "transparent", border: `1px solid ${metric === key ? "rgba(34,211,238,0.4)" : "var(--border-subtle)"}`, color: metric === key ? "#a5f3fc" : "var(--text-muted)" }}>
              {key}
            </button>
          ))}
        </div>
        <div style={{ display: "flex", gap: "4px" }}>
          {WINDOWS.map((key) => (
            <button key={key} type="button" onClick={() => setWindowDays(key)} aria-pressed={windowDays === key} data-testid={`growth-window-${key}`}
              style={{ fontSize: "10px", fontWeight: "700", padding: "3px 7px", borderRadius: "6px", cursor: "pointer", background: windowDays === key ? "rgba(255,255,255,0.08)" : "transparent", border: `1px solid ${windowDays === key ? "var(--border-subtle)" : "transparent"}`, color: windowDays === key ? "#fff" : "var(--text-muted)" }}>
              {key}d
            </button>
          ))}
        </div>
      </div>

      <style>{`
        .growth-row-wrap { position: relative; flex-shrink: 0; }
        .growth-hide-btn { position: absolute; top: 5px; right: 5px; width: 22px; height: 22px; display: inline-grid; place-items: center; border-radius: 6px; border: 1px solid transparent; background: rgba(0,0,0,0.35); color: var(--text-muted); cursor: pointer; opacity: 0.55; transition: opacity 140ms ease, background-color 140ms ease, color 140ms ease; }
        .growth-row-wrap:hover .growth-hide-btn, .growth-hide-btn:focus-visible { opacity: 1; }
        .growth-hide-btn:hover { color: #fff; background: rgba(var(--accent-rgb),0.28); border-color: rgba(var(--accent-rgb),0.45); }
        @media (prefers-reduced-motion: reduce) { .growth-hide-btn { transition: none; } }
      `}</style>
      <div data-testid="growth-filters" style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px", marginTop: "8px" }}>
        <button type="button" aria-pressed={trackedOnly} data-testid="growth-filter-tracked" title="Only posts you added with Track growth on the Competitors page"
          onClick={() => setTrackedOnly((value) => !value)} style={chipStyle(trackedOnly)}>
          Tracked only ({growth.watchedCount || 0})
        </button>
        <button type="button" aria-pressed={showHidden} data-testid="growth-filter-hidden" title="Posts you hid from this list; restore them here"
          onClick={() => setShowHidden((value) => !value)} style={chipStyle(showHidden)}>
          Hidden ({growth.hiddenCount || 0})
        </button>
        {totalWithHistory > DEFAULT_LIMIT && (
          <button type="button" data-testid="growth-show-more" onClick={() => setExpanded((value) => !value)} style={chipStyle(false)}>
            {expanded ? "Show top 10" : `Show top ${Math.min(EXPANDED_LIMIT, totalWithHistory)}`}
          </button>
        )}
        <Link href="/competitors" data-testid="growth-add-posts" style={{ fontSize: "10px", fontWeight: 700, color: "#a5f3fc", textDecoration: "none", marginLeft: "auto" }}>
          Track more posts
        </Link>
      </div>
      <p style={{ fontSize: "10px", color: "var(--text-muted)", marginTop: "6px", lineHeight: 1.45 }}>
        Every scanned post is measured. &quot;Tracked&quot; means on your watchlist (Competitors, Track growth), which Refresh re-reads first.
      </p>
      {hideError && (
        <p role="alert" data-testid="growth-hide-error" style={{ fontSize: "10px", color: "#fca5a5", marginTop: "6px" }}>{hideError}</p>
      )}

      {(growth.awaitingTracked || []).length > 0 && (
        <div data-testid="growth-awaiting" style={{ marginTop: "10px", padding: "10px", borderRadius: "10px", border: "1px dashed rgba(34,211,238,0.35)", background: "rgba(34,211,238,0.05)" }}>
          <p style={{ fontSize: "11px", fontWeight: 800, color: "#a5f3fc" }}>
            Tracked, waiting for a 2nd reading ({growth.awaitingTracked.length})
          </p>
          <p style={{ fontSize: "10px", color: "var(--text-muted)", marginTop: "2px", lineHeight: 1.45 }}>
            Growth needs two readings of a post. Press Refresh metrics (or wait for the next scan) and these will move into the list below.
          </p>
          <div style={{ display: "flex", flexDirection: "column", gap: "6px", marginTop: "8px" }}>
            {growth.awaitingTracked.map((post) => (
              <div key={post.postId} data-testid="growth-awaiting-row" style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
                <GrowthThumbnail mover={post} />
                <div style={{ minWidth: 0 }}>
                  <p style={{ fontSize: "11px", fontWeight: 700, color: "#fff", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {post.competitor || "Unknown"} <span style={{ color: "var(--text-muted)", fontWeight: 600 }}>· {post.platform}</span>
                  </p>
                  {post.caption && (
                    <p style={{ fontSize: "10px", color: "var(--text-secondary)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{post.caption}</p>
                  )}
                </div>
                <span style={{ marginLeft: "auto", fontSize: "9px", color: "var(--text-muted)", whiteSpace: "nowrap", border: "1px solid var(--border-subtle)", borderRadius: "999px", padding: "1px 6px" }}>1 reading</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {!hasHistory ? (
        <p data-testid="growth-empty" style={{ marginTop: "14px", fontSize: "11px", color: "var(--text-muted)" }}>
          {showHidden ? "No hidden posts." : trackedOnly ? "None of your tracked posts has 2+ readings yet." : "Growth appears after the next scan or refresh."}
        </p>
      ) : (
        <div style={{ position: "relative", marginTop: "10px" }}>
          <div
            data-testid="growth-list-scroll"
            className="growth-scroll-list growth-scroll-competitor"
            onScroll={handleListScroll(setCompAtBottom)}
            style={{ display: "flex", flexDirection: "column", gap: "6px" }}
          >
            {shownMovers.map((mover) => {
              const spanText = spanLabel(mover, windowDays);
              const staleText = staleReadingLabel(mover.toAt);
              return (
              <div key={mover.postId} className="growth-row-wrap" data-testid="growth-row-wrap">
              <button
                type="button"
                onClick={() => openHistory(mover)}
                className="growth-mover-row"
                data-testid="growth-row"
                style={{
                  padding: "8px 10px", borderRadius: "8px", cursor: "pointer", textAlign: "left",
                  background: "rgba(255,255,255,0.03)", border: "1px solid var(--border-subtle)", color: "inherit",
                  flexShrink: 0,
                }}
              >
                {/* Small thumbnail: the cached poster, else the live URL, else a platform chip. */}
                <GrowthThumbnail mover={mover} />
                <div style={{ minWidth: 0 }}>
                  <p style={{ fontSize: "11px", fontWeight: "700", color: "#fff", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{mover.competitor || "Unknown"} <span style={{ color: "var(--text-muted)", fontWeight: "600" }}>· {mover.platform}</span></p>
                  <p style={{ fontSize: "10px", color: "var(--text-secondary)", display: "flex", flexWrap: "wrap", alignItems: "baseline", columnGap: "6px" }}>
                    <span style={{ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{formatCompact(mover.from)} {"->"} {formatCompact(mover.to)}</span>
                    <span style={{ color: mover.absolute >= 0 ? "#34d399" : "#fca5a5", fontWeight: "700", whiteSpace: "nowrap" }}>{formatDelta(mover.absolute)}</span>
                    <span style={{ color: "var(--text-muted)", whiteSpace: "nowrap" }}>{perDay(mover)}</span>
                  </p>
                  {(spanText || staleText) && (
                    <div data-testid="growth-row-span" style={{ fontSize: "9px", color: "var(--text-muted)", marginTop: "2px", display: "flex", flexDirection: "column", gap: "1px" }}>
                      {spanText && <span>{spanText}</span>}
                      {staleText && <span style={{ whiteSpace: "nowrap" }}>{staleText}</span>}
                    </div>
                  )}
                  <div style={{ display: "flex", gap: "4px", marginTop: "4px", flexWrap: "wrap" }} data-testid="growth-chips">
                    {["24h", "72h", "7d", "30d"].map((key) => {
                      const value = mover.checkpoints?.[key];
                      return (
                        <span key={key} data-testid={`growth-row-chip-${key}`} style={{ fontSize: "9px", padding: "1px 5px", borderRadius: "999px", border: "1px solid var(--border-subtle)", color: value === null || value === undefined ? "var(--text-muted)" : "#a5f3fc", whiteSpace: "nowrap" }}>
                          {key} {value === null || value === undefined ? "--" : formatCompact(value)}
                        </span>
                      );
                    })}
                  </div>
                </div>
                <div style={{ width: "100%", overflow: "hidden", display: "flex", alignItems: "center" }}>
                  <Sparkline points={mover.sparkline} width={76} height={24} label={`${mover.competitor} ${metric}`} scale={sparklineScale} />
                </div>
                <span style={{ fontSize: "10px", color: "var(--text-muted)", whiteSpace: "nowrap", justifySelf: "end", fontVariantNumeric: "tabular-nums" }}>{growthX(mover.from, mover.to)}</span>
              </button>
              <button
                type="button"
                className="growth-hide-btn"
                data-testid={showHidden ? "growth-restore" : "growth-hide"}
                aria-label={`${showHidden ? "Restore" : "Hide"} ${mover.competitor || "post"} ${showHidden ? "in" : "from"} Post Growth`}
                title={showHidden ? "Restore to the list" : "Hide from this list (nothing is deleted)"}
                onClick={() => setPostHidden(mover, !showHidden)}
              >
                {showHidden ? <Undo2 size={12} /> : <EyeOff size={12} />}
              </button>
              </div>
              );
            })}
          </div>
          {shownMovers.length > 3 && !compAtBottom && (
            <div data-testid="growth-scroll-fade" className="growth-scroll-fade" aria-hidden="true" />
          )}
        </div>
      )}

      <p style={{ marginTop: "10px", fontSize: "10px", color: "var(--text-muted)", display: "flex", alignItems: "center", gap: "5px" }} data-testid="growth-last-refreshed">
        <Clock size={10} />
        {refreshRunning
          ? `Refreshing${refresh.runId ? ` (run ${String(refresh.runId).slice(0, 8)})` : ""}...`
          : lastRefreshed
            ? `Competitor data as of ${new Date(lastRefreshed).toLocaleString("en-GB", { timeZone: "Asia/Colombo" })}${refresh.state === "completed" ? " · completed" : ""}`
            : "No competitor data yet"}
        {refresh.error ? ` · ${refresh.error}` : ""}
      </p>
      </>
      )}

      {openMover && (
        <GrowthDialog
          postTitle={`${openMover.competitor || "Post"} · ${openMover.platform || ""}`}
          history={history || { snapshots: [] }}
          metric={metric}
          onClose={() => { setOpenMover(null); setHistory(null); }}
        />
      )}
      {openLinked && (
        <GrowthDialog
          postTitle={`${openLinked.filename} · ${openLinked.platform}`}
          history={{ snapshots: openLinked.points || [] }}
          metric="views"
          forecastBand={{ p25: openLinked.p25, p50: openLinked.p50, p75: openLinked.p75 }}
          onClose={() => setOpenLinked(null)}
        />
      )}
    </div>
  );
}

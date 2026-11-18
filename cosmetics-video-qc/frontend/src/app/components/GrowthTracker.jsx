"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowUpRight, Clock, RefreshCw } from "lucide-react";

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
  const [metric, setMetric] = useState("likes");
  const [windowDays, setWindowDays] = useState("7");
  const [growth, setGrowth] = useState({ windows: {}, postsWithHistory: 0 });
  const [caps, setCaps] = useState({ maxItems: 30, maxUsd: 0.25 });
  const [refresh, setRefresh] = useState({ state: "idle", lastFinishedAt: null, lastRefreshedAt: meta.asOf || null, error: null, runId: null });
  const [openMover, setOpenMover] = useState(null);
  const [history, setHistory] = useState(null);
  const [confirming, setConfirming] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/dashboard/growth?metric=${metric}`);
      if (response.ok) setGrowth(await response.json());
    } catch (_) {
      // Keep the last numbers rather than blanking the card.
    }
  }, [metric]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    fetch("/api/competitors/posts/refresh")
      .then((response) => (response.ok ? response.json() : null))
      .then((json) => { if (json) setCaps({ maxItems: json.maxItems, maxUsd: json.maxUsd }); })
      .catch(() => {});
  }, []);

  const movers = useMemo(() => growth?.windows?.[windowDays] || [], [growth, windowDays]);
  const shownMovers = useMemo(() => movers.slice(0, 5), [movers]);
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
  const refreshRunning = refresh.state === "running";
  const lastRefreshed = refresh.lastRefreshedAt || meta.asOf || null;

  return (
    <div data-testid="growth-tracker" style={{ marginTop: "16px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
        <p style={{ fontSize: "12px", fontWeight: "800", color: "#fff", display: "flex", alignItems: "center", gap: "6px" }}>
          <ArrowUpRight size={14} color="#22d3ee" /> Post Growth
        </p>
        <button
          type="button"
          onClick={() => setConfirming(true)}
          disabled={refreshRunning}
          data-testid="refresh-metrics"
          style={{
            fontSize: "11px", fontWeight: "700", display: "inline-flex", alignItems: "center", gap: "5px",
            padding: "5px 10px", borderRadius: "7px", cursor: refreshRunning ? "not-allowed" : "pointer",
            background: "rgba(34,211,238,0.12)", border: "1px solid rgba(34,211,238,0.35)",
            color: refreshRunning ? "var(--text-muted)" : "#a5f3fc", opacity: refreshRunning ? 0.7 : 1,
          }}
        >
          <RefreshCw size={12} /> {refreshRunning ? "Refreshing..." : "Refresh metrics"}
        </button>
      </div>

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
          {growth.postsWithHistory > 0
            ? `${growth.postsWithHistory} tracked post${growth.postsWithHistory === 1 ? "" : "s"} have 2+ readings; growth updates after the next scan or refresh.`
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

      {!hasHistory ? (
        <p data-testid="growth-empty" style={{ marginTop: "14px", fontSize: "11px", color: "var(--text-muted)" }}>
          Growth appears after the next scan or refresh.
        </p>
      ) : (
        <div style={{ marginTop: "10px", display: "flex", flexDirection: "column", gap: "6px" }}>
          {shownMovers.map((mover) => (
            <button
              key={mover.postId}
              type="button"
              onClick={() => openHistory(mover)}
              data-testid="growth-row"
              style={{
                display: "grid", gridTemplateColumns: "auto minmax(0,1fr) 92px auto", alignItems: "center", gap: "8px",
                padding: "7px 8px", borderRadius: "8px", cursor: "pointer", textAlign: "left",
                background: "rgba(255,255,255,0.03)", border: "1px solid var(--border-subtle)", color: "inherit",
              }}
            >
              {/* Small thumbnail: the cached poster, else the live URL, else a platform chip. */}
              <GrowthThumbnail mover={mover} />
              <div style={{ minWidth: 0 }}>
                <p style={{ fontSize: "11px", fontWeight: "700", color: "#fff", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{mover.competitor || "Unknown"} <span style={{ color: "var(--text-muted)", fontWeight: "600" }}>· {mover.platform}</span></p>
                <p style={{ fontSize: "10px", color: "var(--text-secondary)" }}>
                  {formatCompact(mover.from)} {"->"} {formatCompact(mover.to)}
                  <span style={{ color: mover.absolute >= 0 ? "#34d399" : "#fca5a5", marginLeft: "6px", fontWeight: "700" }}>{formatDelta(mover.absolute)}</span>
                  <span style={{ color: "var(--text-muted)", marginLeft: "6px" }}>{perDay(mover)}</span>
                </p>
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
              <Sparkline points={mover.sparkline} width={92} height={24} label={`${mover.competitor} ${metric}`} scale={sparklineScale} />
              <span style={{ fontSize: "10px", color: "var(--text-muted)", whiteSpace: "nowrap", justifySelf: "end" }}>{growthX(mover.from, mover.to)}</span>
            </button>
          ))}
        </div>
      )}

      <p style={{ marginTop: "10px", fontSize: "10px", color: "var(--text-muted)", display: "flex", alignItems: "center", gap: "5px" }} data-testid="growth-last-refreshed">
        <Clock size={10} />
        {refreshRunning
          ? `Refreshing${refresh.runId ? ` (run ${String(refresh.runId).slice(0, 8)})` : ""}...`
          : lastRefreshed
            ? `Last refreshed ${new Date(lastRefreshed).toLocaleString("en-GB", { timeZone: "Asia/Colombo" })}${refresh.state === "completed" ? " · completed" : ""}`
            : "Not refreshed yet"}
        {refresh.error ? ` · ${refresh.error}` : ""}
      </p>



      {openMover && (
        <GrowthDialog
          postTitle={`${openMover.competitor || "Post"} · ${openMover.platform || ""}`}
          history={history || { snapshots: [] }}
          metric={metric}
          onClose={() => { setOpenMover(null); setHistory(null); }}
        />
      )}
    </div>
  );
}

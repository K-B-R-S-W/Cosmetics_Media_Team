"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ExternalLink, Search, Users, X } from "lucide-react";

import {
  LEADERBOARD_METRICS,
  PLATFORMS,
  PLATFORM_LABELS,
  formatCompact,
  formatRate,
  rankRows,
} from "@/lib/leaderboard";
import RankSelect from "@/app/components/RankSelect";

/**
 * P15 — Presenter & Talent leaderboard, ranked by ACCOUNT.
 *
 * P15 fixes:
 *   * "Rank by" is a custom listbox (the native popup was white-on-white);
 *   * the card only ever shows the top 10 and its list has a fixed height, so one open row
 *     cannot stretch the card or shove the Forecast card beside it down;
 *   * "Show all" opens a real modal with a table, a search box and the same accordion;
 *   * the expanded panel is a labelled stat grid, then platform chips, then the top 3 reels.
 */
const HINTS = {
  followers: "Audience size, from the last profile snapshot",
  medianViews: "Typical post, ignores viral outliers",
  avgLikes: "Average likes per post this month",
  avgComments: "Average comments per post",
  avgShares: "Average shares per post",
  engagementPerView: "(likes + comments + shares) / views",
  followerGrowth: "Followers now minus the previous snapshot",
  reels: "Posts in the last 30 days",
  postsPerWeek: "Posting cadence, weighted by the observed window",
};

const UNKNOWN_TITLE = "Not reported by the platform or not captured yet";

function metricCell(row, metric) {
  const value = row.rankValue;
  if (value === null || value === undefined) return "--";
  switch (metric) {
    case "engagementPerView":
      return formatRate(value);
    case "postsPerWeek":
      return Number(value).toFixed(1);
    case "followerGrowth":
      return `${value > 0 ? "+" : ""}${formatCompact(value)}`;
    default:
      return formatCompact(value);
  }
}

function StatCell({ label, value, format = formatCompact }) {
  const unknown = value === null || value === undefined;
  return (
    <div data-testid="stat-cell" style={{ minWidth: 0 }}>
      <p style={{ fontSize: "9px", textTransform: "uppercase", letterSpacing: "0.4px", color: "var(--text-muted)" }}>{label}</p>
      <p
        title={unknown ? UNKNOWN_TITLE : undefined}
        style={{ fontSize: "12px", fontWeight: "700", color: unknown ? "var(--text-muted)" : "#fff", marginTop: "2px", whiteSpace: "nowrap" }}
      >
        {unknown ? "--" : format(value)}
      </p>
    </div>
  );
}

/** The expanded panel: labelled grid, platform chips, then the top 3 reels as rows. */
function ExpandedRow({ row, platformRows }) {
  const [tab, setTab] = useState(row.platform);
  const siblings = (platformRows || []).filter((entry) => entry.account === row.account);
  const view = siblings.find((entry) => entry.platform === tab) || row;

  return (
    <div data-testid="leaderboard-detail" style={{ padding: "10px 12px 12px" }}>
      {siblings.length > 1 && (
        <div style={{ display: "flex", gap: "4px", marginBottom: "8px", flexWrap: "wrap" }} role="tablist" aria-label="Platform breakdown">
          {siblings.map((entry) => (
            <button
              key={entry.platform}
              type="button"
              role="tab"
              aria-selected={tab === entry.platform}
              data-testid={`leaderboard-platform-tab-${entry.platform}`}
              onClick={() => setTab(entry.platform)}
              style={{
                fontSize: "10px", fontWeight: "700", padding: "3px 8px", borderRadius: "6px", cursor: "pointer",
                background: tab === entry.platform ? "rgba(168,85,247,0.2)" : "transparent",
                border: `1px solid ${tab === entry.platform ? "rgba(168,85,247,0.5)" : "var(--border-subtle)"}`,
                color: tab === entry.platform ? "#e9d5ff" : "var(--text-muted)",
              }}
            >
              {entry.platformLabel}
            </button>
          ))}
        </div>
      )}

      <div
        data-testid="leaderboard-stats"
        style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(88px, 1fr))", gap: "8px 10px" }}
      >
        <StatCell label="Median views" value={view.medianViews} />
        <StatCell label="Avg views" value={view.avgViews} />
        <StatCell label="Avg likes" value={view.avgLikes} />
        <StatCell label="Avg comments" value={view.avgComments} />
        <StatCell label="Avg shares" value={view.avgShares} />
        <StatCell label="Engagement / view" value={view.engagementPerView} format={(value) => formatRate(value)} />
        <StatCell label="Engagement / follower" value={view.engagementPerFollower} format={(value) => formatRate(value)} />
        <StatCell label="Posts / week" value={view.postsPerWeek} format={(value) => Number(value).toFixed(1)} />
        <StatCell label="Followers" value={view.followers} />
        <StatCell label="Follower growth" value={view.followerGrowth} format={(value) => `${value > 0 ? "+" : ""}${formatCompact(value)}`} />
        <StatCell label="Reels (total)" value={view.reelsTotal} />
      </div>

      {siblings.length > 1 && (
        <div style={{ display: "flex", gap: "5px", flexWrap: "wrap", marginTop: "10px" }} data-testid="leaderboard-platform-chips">
          {siblings.map((entry) => (
            <span key={entry.platform} style={{ fontSize: "9px", fontWeight: "700", padding: "2px 7px", borderRadius: "999px", border: "1px solid var(--border-subtle)", color: "var(--text-secondary)" }}>
              {PLATFORM_LABELS[entry.platform] || entry.platformLabel} {entry.reels}
            </span>
          ))}
        </div>
      )}

      {(view.topReels || []).length > 0 && (
        <div style={{ marginTop: "10px" }} data-testid="leaderboard-top-reels">
          {view.topReels.slice(0, 3).map((reel, index) => (
            <div key={reel.url} style={{ display: "grid", gridTemplateColumns: "16px minmax(0, 1fr) auto 70px 22px", alignItems: "center", gap: "8px", padding: "3px 0", borderTop: index ? "1px solid var(--border-subtle)" : "none" }}>
              <span style={{ fontSize: "9px", color: "var(--text-muted)", fontWeight: "700" }}>{index + 1}</span>
              <span
                title={reel.caption || ""}
                style={{ fontSize: "11px", color: "var(--text-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
              >
                {reel.caption || "No caption"}
              </span>
              <span style={{ fontSize: "10px", color: "var(--text-muted)", whiteSpace: "nowrap" }}>{reel.views === null || reel.views === undefined ? "--" : `${formatCompact(reel.views)} views`}</span>
              <span style={{ fontSize: "9px", color: "var(--text-muted)" }}>{view.platformLabel}</span>
              <a href={reel.url} target="_blank" rel="noreferrer" aria-label={`Open this ${view.platformLabel} reel`} style={{ color: "#a5f3fc", display: "grid", placeItems: "center" }}>
                <ExternalLink size={12} />
              </a>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** One row of the list: a button (accordion header) and, when open, the expanded panel. */
function LeaderboardRow({ row, metric, open, onToggle, platformRows }) {
  return (
    <div style={{ borderRadius: "8px", background: row.isOwn ? "rgba(244,63,94,0.07)" : "rgba(255,255,255,0.03)", border: `1px solid ${row.isOwn ? "rgba(244,63,94,0.3)" : "var(--border-subtle)"}` }}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        data-testid="leaderboard-row"
        style={{ width: "100%", display: "grid", gridTemplateColumns: "26px minmax(0,1fr) auto 24px", alignItems: "center", gap: "8px", padding: "8px 10px", background: "transparent", border: "none", cursor: "pointer", textAlign: "left", color: "inherit" }}
      >
        <span style={{ fontSize: "11px", fontWeight: "800", color: row.rank ? "#fff" : "var(--text-muted)" }}>{row.rank ?? "--"}</span>
        <span style={{ minWidth: 0 }}>
          <span style={{ display: "block", fontSize: "12px", fontWeight: "700", color: "#fff", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {row.account}{row.isOwn ? " (us)" : ""}
          </span>
          <span style={{ display: "block", fontSize: "10px", color: "var(--text-muted)" }}>
            {row.platformLabel || PLATFORM_LABELS[row.platform]}
            {row.platforms ? ` · ${row.platforms.length} platforms` : ""}
          </span>
        </span>
        <span style={{ fontSize: "12px", fontWeight: "700", color: "#a5f3fc", textAlign: "right", whiteSpace: "nowrap" }}>{metricCell(row, metric)}</span>
        <ChevronDown size={13} style={{ transform: open ? "rotate(180deg)" : "none", transition: "transform 0.15s ease", color: "var(--text-muted)" }} />
      </button>
      {open && <ExpandedRow row={row} platformRows={platformRows} />}
    </div>
  );
}

/** The "Show all" dialog: same ranking, a table, a search box and the same accordion. */
function AllRowsDialog({ rows, platformRows, metric, metricLabel, onClose }) {
  const [query, setQuery] = useState("");
  const [openKey, setOpenKey] = useState(null);
  const panelRef = useRef(null);
  const closeRef = useRef(null);
  // The card is a .glass-panel with backdrop-filter, which would trap a fixed child, so
  // the dialog is rendered at document.body instead.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    return () => { document.body.style.overflow = previousOverflow; };
  }, []);

  const onKeyDown = useCallback((event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = panelRef.current?.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])');
    if (!focusable || focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }, [onClose]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? rows.filter((row) => row.account.toLowerCase().includes(needle)) : rows;
  }, [rows, query]);

  const dialog = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="All ranked accounts"
      data-testid="leaderboard-modal"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
      style={{ position: "fixed", inset: 0, zIndex: 70, display: "grid", placeItems: "center", background: "rgba(2,6,23,0.76)", padding: "20px" }}
    >
      <div
        ref={panelRef}
        onKeyDown={onKeyDown}
        className="leaderboard-modal-panel"
        style={{ width: "min(960px, 100%)", maxHeight: "85vh", overflow: "auto", background: "var(--bg-secondary)", border: "1px solid var(--border-subtle)", borderRadius: "12px" }}
      >
        <div style={{ position: "sticky", top: 0, zIndex: 2, background: "var(--bg-secondary)", borderBottom: "1px solid var(--border-subtle)", padding: "12px 16px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px" }}>
            <p style={{ fontSize: "13px", fontWeight: "800", color: "#fff" }}>All ranked accounts · {metricLabel}</p>
            <button
              type="button"
              ref={closeRef}
              aria-label="Close"
              onClick={onClose}
              data-testid="leaderboard-modal-close"
              style={{ background: "transparent", border: "1px solid var(--border-subtle)", borderRadius: "7px", color: "var(--text-secondary)", cursor: "pointer", width: "26px", height: "26px", display: "grid", placeItems: "center" }}
            >
              <X size={14} />
            </button>
          </div>
          <label style={{ display: "flex", alignItems: "center", gap: "6px", marginTop: "8px", fontSize: "11px", color: "var(--text-muted)" }}>
            <Search size={12} />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search account"
              aria-label="Search account"
              data-testid="leaderboard-search"
              style={{ flex: 1, background: "var(--bg-tertiary)", color: "var(--text-primary)", border: "1px solid var(--border-subtle)", borderRadius: "7px", padding: "5px 8px", fontSize: "11px" }}
            />
          </label>
        </div>

        <div style={{ position: "sticky", top: "78px", zIndex: 1, display: "grid", whiteSpace: "nowrap", gridTemplateColumns: "26px minmax(96px,1.5fr) 72px 60px 50px 62px 54px 58px 56px 50px", gap: "6px", padding: "6px 16px", background: "var(--bg-tertiary)", fontSize: "9px", textTransform: "uppercase", letterSpacing: "0.4px", color: "var(--text-muted)", borderBottom: "1px solid var(--border-subtle)" }} data-testid="leaderboard-table-head" className="leaderboard-table-head">
          <span>Rank</span><span>Account</span><span>Platform</span><span>{metricLabel}</span><span>Reels 30d</span>
          <span>Median views</span><span>Avg likes</span><span>Engagement</span><span>Followers</span><span>Growth</span>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "4px", padding: "8px 16px 16px" }} data-testid="leaderboard-all-rows">
          {filtered.map((row) => {
            const key = `${row.account}::${row.platform}`;
            return (
              <div key={key}>
                <div style={{ display: "grid", gridTemplateColumns: "26px minmax(96px,1.5fr) 72px 60px 50px 62px 54px 58px 56px 50px", gap: "6px", alignItems: "center", padding: "5px 0", fontSize: "11px", color: "var(--text-secondary)" }}>
                  <span style={{ fontWeight: "800", color: "#fff" }}>{row.rank ?? "--"}</span>
                  <button type="button" onClick={() => setOpenKey(openKey === key ? null : key)} aria-expanded={openKey === key} data-testid="leaderboard-all-row" style={{ display: "block", width: "100%", textAlign: "left", background: "transparent", border: "none", color: "#fff", fontWeight: "700", cursor: "pointer", padding: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: "11px" }}>
                    {row.account}{row.isOwn ? " (us)" : ""}
                  </button>
                  <span>{row.platformLabel || PLATFORM_LABELS[row.platform]}</span>
                  <span style={{ color: "#a5f3fc", fontWeight: "700" }}>{metricCell(row, metric)}</span>
                  <span>{row.reels ?? "--"}</span>
                  <span>{row.medianViews === null || row.medianViews === undefined ? "--" : formatCompact(row.medianViews)}</span>
                  <span>{row.avgLikes === null || row.avgLikes === undefined ? "--" : formatCompact(row.avgLikes)}</span>
                  <span>{formatRate(row.engagementPerView)}</span>
                  <span>{row.followers === null || row.followers === undefined ? "--" : formatCompact(row.followers)}</span>
                  <span>{row.followerGrowth === null || row.followerGrowth === undefined ? "--" : `${row.followerGrowth > 0 ? "+" : ""}${formatCompact(row.followerGrowth)}`}</span>
                </div>
                {openKey === key && <ExpandedRow row={row} platformRows={platformRows} />}
              </div>
            );
          })}
          {filtered.length === 0 && <p style={{ fontSize: "11px", color: "var(--text-muted)", padding: "12px 0" }}>No account matches “{query}”.</p>}
        </div>
      </div>
    </div>
  );
  return mounted ? createPortal(dialog, document.body) : dialog;
}

export default function LeaderboardCard({ leaderboard, asOf }) {
  const rows = leaderboard?.rows || [];
  const [metric, setMetric] = useState(leaderboard?.requestedMetric || leaderboard?.metric || "followers");
  const [platform, setPlatform] = useState("all");
  const [expanded, setExpanded] = useState(null);
  const [modalOpen, setModalOpen] = useState(false);
  const showAllRef = useRef(null);

  // The API sends one row per account (platform "all") plus the per-platform rows it
  // aggregated; ranking is shared with the card's own filter, so both always agree.
  const platformRows = useMemo(() => (rows || []).flatMap((row) => row.platforms || []), [rows]);
  const ordered = useMemo(() => rankRows(rows, metric, platform), [rows, metric, platform]);
  const visible = ordered.slice(0, 10);
  const availablePlatforms = ["all", ...PLATFORMS.filter((key) => (rows || []).some((row) => row.platform === key || (row.platforms || []).some((entry) => entry.platform === key)))];
  const asOfText = asOf ? new Date(asOf).toLocaleString("en-GB", { timeZone: "Asia/Colombo" }) : null;
  const metricLabel = (LEADERBOARD_METRICS.find((entry) => entry.key === metric) || {}).label || "Followers";
  const notice = leaderboard?.metricNotice || null;

  const closeModal = () => {
    setModalOpen(false);
    // Focus returns to the button that opened it.
    showAllRef.current?.focus();
  };

  return (
    <div className="glass-panel" style={{ padding: "24px" }} data-testid="leaderboard-card">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px", flexWrap: "wrap", gap: "8px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <Users size={18} color="var(--accent-purple)" />
          <h3 style={{ fontSize: "16px", fontWeight: "700" }}>Presenter &amp; Talent Leaderboard</h3>
        </div>
        <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
          {asOfText ? `as of ${asOfText}, Sri Lanka time` : "no scan yet"}
        </span>
      </div>
      <p style={{ fontSize: "11px", color: "var(--text-muted)", marginBottom: "12px" }}>
        Creator / Account{leaderboard?.accounts ? ` · ${leaderboard.accounts} accounts` : ""}
      </p>

      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginBottom: "12px", alignItems: "center" }}>
        <RankSelect
          label="Rank by"
          value={metric}
          testId="leaderboard-metric"
          buttonTestId="leaderboard-metric-listbox"
          options={LEADERBOARD_METRICS.map((entry) => ({ value: entry.key, label: entry.label, hint: HINTS[entry.key] }))}
          onChange={setMetric}
        />
        <div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
          {availablePlatforms.map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setPlatform(key)}
              aria-pressed={platform === key}
              data-testid={`leaderboard-platform-${key}`}
              style={{
                fontSize: "10px", fontWeight: "700", padding: "4px 8px", borderRadius: "6px", cursor: "pointer",
                background: platform === key ? "rgba(168,85,247,0.18)" : "transparent",
                border: `1px solid ${platform === key ? "rgba(168,85,247,0.45)" : "var(--border-subtle)"}`,
                color: platform === key ? "#e9d5ff" : "var(--text-muted)",
              }}
            >
              {key === "all" ? "All" : PLATFORM_LABELS[key]}
            </button>
          ))}
        </div>
      </div>

      {notice && (
        <p data-testid="leaderboard-notice" style={{ fontSize: "11px", color: "#fbbf24", marginBottom: "10px" }}>{notice}</p>
      )}

      {visible.length === 0 ? (
        <div style={{ padding: "36px 20px", textAlign: "center", borderRadius: "10px", background: "rgba(0,0,0,0.18)", border: "1px dashed var(--border-subtle)" }} data-testid="leaderboard-empty">
          <p style={{ fontSize: "13px", fontWeight: "600", color: "#fff" }}>No accounts to rank yet</p>
          <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "4px" }}>Run a scan on Competitor Intel to load public post counts.</p>
        </div>
      ) : (
        // A fixed height keeps the card (and the Forecast card beside it) steady when a row opens.
        // A FIXED height (not max-height): the card must not grow when a row expands, and
        // the list scrolls internally instead.
        <div
          data-testid="leaderboard-rows"
          style={{ display: "flex", flexDirection: "column", gap: "6px", height: "520px", maxHeight: "520px", overflowY: "auto", paddingRight: "2px" }}
        >
          {visible.map((row) => {
            const key = `${row.account}::${row.platform}`;
            return (
              <LeaderboardRow
                key={key}
                row={row}
                metric={metric}
                platformRows={platformRows}
                open={expanded === key}
                onToggle={() => setExpanded(expanded === key ? null : key)}
              />
            );
          })}
        </div>
      )}

      {ordered.length > 10 && (
        <button
          type="button"
          ref={showAllRef}
          onClick={() => setModalOpen(true)}
          data-testid="leaderboard-show-all"
          style={{ marginTop: "10px", width: "100%", padding: "8px", borderRadius: "8px", background: "rgba(255,255,255,0.04)", border: "1px solid var(--border-subtle)", color: "#fff", fontSize: "11px", fontWeight: "600", cursor: "pointer" }}
        >
          Show all ({ordered.length})
        </button>
      )}

      {modalOpen && (
        <AllRowsDialog
          rows={ordered}
          platformRows={platformRows}
          metric={metric}
          metricLabel={metricLabel}
          onClose={closeModal}
        />
      )}
    </div>
  );
}

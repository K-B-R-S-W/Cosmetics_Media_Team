"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, ExternalLink, Search, Users, X } from "lucide-react";

import {
  LEADERBOARD_COLUMN_GAP,
  LEADERBOARD_METRICS,
  PLATFORMS,
  PLATFORM_LABELS,
  buildLeaderboardColumns,
  formatCompact,
  formatRate,
  leaderboardColumnLabel,
  leaderboardMetricLabel,
  leaderboardTableMinWidth,
  leaderboardVisibleRows,
  platformCountLabel,
  rankRows,
} from "@/lib/leaderboard";
import RankSelect from "@/app/components/RankSelect";
import ReferenceOnlyTag from "@/app/components/ReferenceOnlyTag";

/**
 * P16 — Presenter & Talent leaderboard, ranked by ACCOUNT.
 *
 * P16 fixes:
 *   * the expanded "All" row keeps its real per-platform rows, so tabs and chips render;
 *   * every top reel carries its own platform instead of "All platforms";
 *   * the "Show all" table has ONE column definition for header and rows (no duplicate
 *     "Median views"), platform chips instead of "All platforms", and scrolls sideways
 *     inside the modal instead of overlapping;
 *   * the stats window is explicit (all tracked posts, the historical behaviour, or the
 *     last 30 days) and the hints follow it;
 *   * the sample size is visible and rows under 5 posts are marked "low sample".
 */
const PLATFORM_ABBR = { instagram: "IG", tiktok: "TT", facebook: "FB", youtube: "YT" };

const STATS_WINDOWS = [
  { key: "30d", label: "Last 30 days" },
  { key: "all", label: "All scraped posts" },
];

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

function columnText(row, column, metric) {
  if (column.key === "selected") return metricCell(row, metric);
  if (column.active && column.metricKey) return metricCell(row, metric);
  switch (column.metricKey) {
    case "reels":
      return row.reels === null || row.reels === undefined ? "--" : String(row.reels);
    case "engagementPerView":
      return formatRate(row.engagementPerView);
    case "followerGrowth":
      return row.followerGrowth === null || row.followerGrowth === undefined
        ? "--"
        : `${row.followerGrowth > 0 ? "+" : ""}${formatCompact(row.followerGrowth)}`;
    default:
      return formatCompact(row[column.metricKey]);
  }
}

function StatCell({ label, value, format = formatCompact }) {
  const unknown = value === null || value === undefined;
  return (
    <div data-testid="stat-cell" style={{ minWidth: 0, display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: "10px" }}>
      <span style={{ fontSize: "11px", color: "var(--text-muted)", minWidth: 0 }}>{label}</span>
      <span
        title={unknown ? UNKNOWN_TITLE : undefined}
        style={{ fontSize: "13px", fontWeight: "700", color: unknown ? "var(--text-muted)" : "#fff", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}
      >
        {unknown ? "--" : format(value)}
      </span>
    </div>
  );
}

/** Small IG / TT / FB badges for the platforms the account actually has. */
function PlatformBadges({ row, onlyWithFollowers = false }) {
  const raw = row.platforms?.length ? row.platforms.map((entry) => entry.platform) : [row.platform];
  const platforms = [...new Set(raw.filter((platform) => PLATFORMS.includes(platform)))];
  const visible = onlyWithFollowers
    ? platforms.filter((platform) => {
      const entry = (row.platforms || []).find((item) => item.platform === platform);
      return entry ? entry.followers !== null : row.followers !== null;
    })
    : platforms;
  if (!visible.length) return <span style={{ color: "var(--text-muted)" }}>--</span>;
  return (
    <span data-testid="leaderboard-platform-badges" style={{ display: "inline-flex", gap: "3px", flexWrap: "nowrap" }}>
      {visible.map((platform) => (
        <span
          key={platform}
          data-platform={platform}
          title={PLATFORM_LABELS[platform] || platform}
          style={{
            fontSize: "8px", fontWeight: "800", letterSpacing: "0.2px", padding: "1px 4px",
            borderRadius: "4px", border: "1px solid var(--border-subtle)", color: "var(--text-secondary)",
          }}
        >
          {PLATFORM_ABBR[platform] || platform}
        </span>
      ))}
    </span>
  );
}

/** The row's second line: platform badges plus an honest audience-data note. */
function RowPlatformLine({ row }) {
  if (row.platform && row.platform !== "all") {
    return (
      <span data-testid="leaderboard-row-platform" style={{ display: "block", fontSize: "10px", color: "var(--text-muted)" }}>
        {row.platformLabel || PLATFORM_LABELS[row.platform]}
      </span>
    );
  }
  const missing = row.followersMissingPlatforms || [];
  const known = Number.isFinite(Number(row.followersPlatformsKnown))
    ? Number(row.followersPlatformsKnown)
    : (row.platforms || []).filter((entry) => entry.followers !== null).length;
  const total = known + missing.length;
  const missingLabels = missing.map((platform) => PLATFORM_LABELS[platform] || platform);
  return (
    <span data-testid="leaderboard-row-platform" style={{ display: "flex", alignItems: "center", gap: "5px", fontSize: "10px", color: "var(--text-muted)", minWidth: 0 }}>
      <PlatformBadges row={row} onlyWithFollowers />
      {missing.length > 0 && (
        <span
          data-testid="leaderboard-audience-note"
          title={`No audience data: ${missingLabels.join(", ")}`}
          style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
        >
          {` \u00b7 ${known} of ${platformCountLabel(total)} ${total === 1 ? "has" : "have"} audience data`}
        </span>
      )}
    </span>
  );
}

function StatBlock({ title, testid, children }) {
  return (
    <section data-testid={testid} style={{ minWidth: 0, padding: "10px 12px", borderRadius: "8px", background: "rgba(255,255,255,0.03)", border: "1px solid var(--border-subtle)" }}>
      <p style={{ fontSize: "10px", fontWeight: "800", textTransform: "uppercase", letterSpacing: "0.06em", color: "var(--text-secondary)", marginBottom: "8px" }}>{title}</p>
      <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>{children}</div>
    </section>
  );
}

/** The expanded panel: tabs, labelled grid, platform chips, then the top 3 reels. */
function ExpandedRow({ row, platformRows, statsWindow }) {
  const siblings = row.platforms?.length
    ? row.platforms
    : (platformRows || []).filter((entry) => entry.account === row.account);
  const tabs = siblings.length > 1 ? [{ platform: "all", platformLabel: "All platforms" }, ...siblings] : siblings;
  const [tab, setTab] = useState(row.platform);
  const view = tab === "all" ? row : siblings.find((entry) => entry.platform === tab) || row;
  // The switch only chooses which pre-computed window is displayed; the numbers themselves
  // are never recalculated or changed here.
  const stats = statsWindow === "30d" && view.stats30d ? view.stats30d : view;
  const sample = Number.isFinite(Number(stats.n)) ? Number(stats.n) : null;
  const lowSample = typeof stats.lowSample === "boolean" ? stats.lowSample : sample !== null && sample < 5;
  const reels = stats.topReels || view.topReels || [];
  const audienceLabel = leaderboardColumnLabel("followers", view.platform || "all");
  const windowText = statsWindow === "30d" ? "Last 30 days" : "All scraped posts";
  const growthLabel = leaderboardMetricLabel("followerGrowth", view.platform || "all");
  const engagementFollowerLabel = view.platform === "youtube" ? "Engagement / subscriber" : "Engagement / follower";

  return (
    <div
      data-testid="leaderboard-detail"
      data-low-sample={lowSample ? "true" : "false"}
      style={{ padding: "10px 12px 12px" }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap", marginBottom: "10px" }}>
        {tabs.length > 1 ? (
          <div style={{ display: "inline-flex", gap: "2px", padding: "2px", borderRadius: "8px", background: "rgba(255,255,255,0.04)", border: "1px solid var(--border-subtle)", flexWrap: "wrap" }} role="tablist" aria-label="Platform breakdown">
            {tabs.map((entry) => (
              <button
                key={entry.platform}
                type="button"
                role="tab"
                aria-selected={tab === entry.platform}
                data-testid={`leaderboard-platform-tab-${entry.platform}`}
                onClick={() => setTab(entry.platform)}
                style={{
                  fontSize: "10px", fontWeight: "700", padding: "3px 9px", borderRadius: "6px", cursor: "pointer", border: "none",
                  background: tab === entry.platform ? "rgba(var(--accent-2-rgb),0.28)" : "transparent",
                  color: tab === entry.platform ? "#e9d5ff" : "var(--text-muted)",
                }}
              >
                {entry.platformLabel || PLATFORM_LABELS[entry.platform]}
              </button>
            ))}
          </div>
        ) : <span />}
        <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "10px", color: "var(--text-muted)" }}>
          <span data-testid="leaderboard-detail-window">{windowText}</span>
          {lowSample && (
            <span data-testid="leaderboard-low-sample" style={{ fontSize: "10px", fontWeight: "700", color: "#fbbf24", padding: "1px 7px", borderRadius: "999px", border: "1px solid rgba(251,191,36,0.4)" }}>
              Low sample · {sample === null ? "unknown" : sample} post{sample === 1 ? "" : "s"}
            </span>
          )}
        </span>
      </div>

      <div data-testid="leaderboard-stats" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 200px), 1fr))", gap: "10px" }}>
        <StatBlock title="Reach" testid="leaderboard-block-reach">
          <StatCell label="Median views" value={stats.medianViews} />
          <StatCell label="Avg views" value={stats.avgViews} />
          <StatCell label={audienceLabel} value={view.followers} />
          <StatCell label={growthLabel} value={view.followerGrowth} format={(value) => `${value > 0 ? "+" : ""}${formatCompact(value)}`} />
        </StatBlock>
        <StatBlock title="Engagement" testid="leaderboard-block-engagement">
          <StatCell label="Avg likes" value={stats.avgLikes} />
          <StatCell label="Avg comments" value={stats.avgComments} />
          <StatCell label="Avg shares" value={stats.avgShares} />
          <StatCell label="Engagement / view" value={stats.engagementPerView} format={(value) => formatRate(value)} />
          <StatCell label={engagementFollowerLabel} value={stats.engagementPerFollower} format={(value) => formatRate(value)} />
        </StatBlock>
        <StatBlock title="Activity" testid="leaderboard-block-activity">
          <StatCell label="Posts / week" value={stats.postsPerWeek} format={(value) => Number(value).toFixed(1)} />
          <StatCell label="Reels, last 30 days" value={view.reels} />
          <StatCell label="Reels, all scraped" value={view.reelsTotal} />
          <StatCell label="Posts counted" value={sample} format={(value) => String(value)} />
        </StatBlock>
      </div>

      {siblings.length > 1 && (
        <div style={{ display: "flex", alignItems: "center", gap: "5px", flexWrap: "wrap", marginTop: "10px" }} data-testid="leaderboard-platform-chips">
          <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>Reels in 30 days:</span>
          {siblings.map((entry) => (
            <span key={entry.platform} style={{ fontSize: "10px", fontWeight: "700", padding: "2px 7px", borderRadius: "999px", border: "1px solid var(--border-subtle)", color: "var(--text-secondary)" }}>
              {PLATFORM_LABELS[entry.platform] || entry.platformLabel} {entry.reels}
            </span>
          ))}
        </div>
      )}

      {reels.length > 0 && (
        <div style={{ marginTop: "10px" }} data-testid="leaderboard-top-reels">
          {reels.slice(0, 3).map((reel, index) => {
            const reelPlatform = reel.platform || (view.platform !== "all" ? view.platform : null);
            const reelLabel = reelPlatform
              ? PLATFORM_LABELS[reelPlatform] || reelPlatform
              : view.platformLabel || "All platforms";
            return (
              <div
                key={reel.url}
                data-testid="leaderboard-top-reel"
                data-platform={reelPlatform || "all"}
                style={{ display: "grid", gridTemplateColumns: "16px auto minmax(0, 1fr) auto 22px", alignItems: "center", gap: "8px", padding: "9px 0", borderTop: index ? "1px solid var(--border-subtle)" : "none" }}
              >
                <span style={{ fontSize: "9px", color: "var(--text-muted)", fontWeight: "700" }}>{index + 1}</span>
                <span data-testid="leaderboard-top-reel-platform" style={{ fontSize: "9px", fontWeight: "800", color: "#e9d5ff", whiteSpace: "nowrap", padding: "2px 6px", borderRadius: "999px", background: "rgba(var(--accent-2-rgb),0.16)", border: "1px solid rgba(var(--accent-2-rgb),0.35)" }}>{reelLabel}</span>
                <span
                  title={reel.caption || ""}
                  style={{ fontSize: "11px", color: "var(--text-secondary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                >
                  {reel.caption || "No caption"}
                </span>
                <span style={{ fontSize: "10px", color: "var(--text-muted)", whiteSpace: "nowrap" }}>{reel.views === null || reel.views === undefined ? "--" : `${formatCompact(reel.views)} views`}</span>
                <a href={reel.url} target="_blank" rel="noreferrer" aria-label={`Open this ${reelLabel} reel`} style={{ color: "#a5f3fc", display: "grid", placeItems: "center" }}>
                  <ExternalLink size={12} />
                </a>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** One row of the list: a button (accordion header) and, when open, the expanded panel. */
function LeaderboardRow({ row, metric, open, onToggle, platformRows, statsWindow }) {
  return (
    <div
      data-testid="leaderboard-row-wrap"
      style={{
        borderRadius: "8px", background: row.isOwn ? "rgba(var(--accent-rgb),0.07)" : "rgba(255,255,255,0.03)", border: `1px solid ${row.isOwn ? "rgba(var(--accent-rgb),0.3)" : "var(--border-subtle)"}`,
        // Spare height in the card is shared between the rows (up to a cap) instead of
        // piling up as an empty block under the last one. Content never shrinks.
        flex: "1 1 auto", display: "flex", flexDirection: "column", justifyContent: "center",
        maxHeight: open ? "none" : "78px",
      }}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        data-testid="leaderboard-row"
        style={{ width: "100%", display: "grid", gridTemplateColumns: "26px minmax(0,1fr) auto 24px", alignItems: "center", gap: "8px", padding: "8px 10px", background: "transparent", border: "none", cursor: "pointer", textAlign: "left", color: "inherit" }}
      >
        <span style={{ fontSize: "11px", fontWeight: "800", color: row.rank ? "#fff" : "var(--text-muted)" }}>{row.rank ?? "--"}</span>
        <span style={{ minWidth: 0 }}>
          <span data-testid="leaderboard-row-account" style={{ display: "block", fontSize: "12px", fontWeight: "700", color: "#fff", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            <span style={{ display: "flex", alignItems: "center", minWidth: 0 }}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 }}>{row.account}{row.isOwn ? " (us)" : ""}</span>
              <ReferenceOnlyTag show={row.referenceOnly} compact />
            </span>
          </span>
          <RowPlatformLine row={row} />
        </span>
        <span data-testid="leaderboard-row-metric" style={{ fontSize: "12px", fontWeight: "700", color: "#a5f3fc", textAlign: "right", whiteSpace: "nowrap" }}>{metricCell(row, metric)}</span>
        <ChevronDown size={13} style={{ transform: open ? "rotate(180deg)" : "none", transition: "transform 0.15s ease", color: "var(--text-muted)" }} />
      </button>
      {open && <ExpandedRow row={row} platformRows={platformRows} statsWindow={statsWindow} />}
    </div>
  );
}

/** The "Show all" dialog: same ranking, a table, a search box and the same accordion. */
function AllRowsDialog({ rows, platformRows, metric, metricLabel, platform, statsWindow, onClose }) {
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

  const columns = useMemo(() => buildLeaderboardColumns(metric, platform), [metric, platform]);
  const template = columns.map((column) => column.width).join(" ");
  const minWidth = leaderboardTableMinWidth(columns);
  const gridStyle = { display: "grid", gridTemplateColumns: template, columnGap: `${LEADERBOARD_COLUMN_GAP}px`, alignItems: "center" };

  const dialog = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="All ranked accounts"
      data-testid="leaderboard-modal"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
      style={{ position: "fixed", inset: 0, zIndex: 120, display: "grid", placeItems: "center", background: "rgba(2,6,23,0.76)", padding: "20px" }}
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

        {/* One horizontal scroll container for the header AND the rows, so a narrow modal
            scrolls sideways instead of letting the header cells overlap. */}
        <div style={{ overflowX: "auto" }} data-testid="leaderboard-table-scroll">
          <div style={{ minWidth }}>
            <div
              style={{ ...gridStyle, padding: "6px 16px", background: "var(--bg-tertiary)", fontSize: "11px", color: "var(--text-muted)", borderBottom: "1px solid var(--border-subtle)" }}
              data-testid="leaderboard-table-head"
            >
              {columns.map((column) => (
                <span
                  key={column.key}
                  data-testid="leaderboard-table-head-cell"
                  data-column={column.key}
                  data-active={column.active ? "true" : "false"}
                  title={column.label}
                  style={{
                    minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
                    textAlign: column.numeric ? "right" : "left",
                    color: column.active ? "#e9d5ff" : undefined,
                    fontWeight: column.active ? 800 : undefined,
                  }}
                >
                  {column.label}{column.active ? <ChevronDown size={9} aria-label="sorted" style={{ display: "inline-block", marginLeft: "2px", verticalAlign: "middle" }} /> : null}
                </span>
              ))}
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: "4px", padding: "8px 16px 16px" }} data-testid="leaderboard-all-rows">
              {filtered.map((row) => {
                const key = `${row.account}::${row.platform}`;
                return (
                  <div key={key}>
                    <div style={{ ...gridStyle, padding: "5px 0", fontSize: "11px", color: "var(--text-secondary)" }} data-testid="leaderboard-all-row-grid">
                      {columns.map((column) => {
                        if (column.key === "rank") {
                          return <span key={column.key} style={{ fontWeight: "800", color: "#fff", textAlign: "right" }}>{row.rank ?? "--"}</span>;
                        }
                        if (column.key === "account") {
                          return (
                            <button
                              key={column.key}
                              type="button"
                              onClick={() => setOpenKey(openKey === key ? null : key)}
                              aria-expanded={openKey === key}
                              data-testid="leaderboard-all-row"
                              title={row.account}
                              style={{ display: "block", minWidth: 0, width: "100%", textAlign: "left", background: "transparent", border: "none", color: "#fff", fontWeight: "700", cursor: "pointer", padding: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: "11px" }}
                            >
                              <span style={{ display: "flex", alignItems: "center", minWidth: 0 }}>
                                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", minWidth: 0 }}>{row.account}{row.isOwn ? " (us)" : ""}</span>
                                <ReferenceOnlyTag show={row.referenceOnly} compact />
                              </span>
                            </button>
                          );
                        }
                        if (column.key === "platform") {
                          return <span key={column.key} style={{ minWidth: 0, whiteSpace: "nowrap" }}><PlatformBadges row={row} /></span>;
                        }
                        return (
                          <span
                            key={column.key}
                            data-column={column.key}
                            style={{
                              minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
                              textAlign: column.numeric ? "right" : "left", fontVariantNumeric: "tabular-nums",
                              color: column.active ? "#a5f3fc" : undefined, fontWeight: column.active ? 700 : undefined,
                            }}
                          >
                            {columnText(row, column, metric)}
                          </span>
                        );
                      })}
                    </div>
                    {openKey === key && <ExpandedRow row={row} platformRows={platformRows} statsWindow={statsWindow} />}
                  </div>
                );
              })}
              {filtered.length === 0 && <p style={{ fontSize: "11px", color: "var(--text-muted)", padding: "12px 0" }}>No account matches “{query}”.</p>}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
  return mounted ? createPortal(dialog, document.body) : dialog;
}

export default function LeaderboardCard({ leaderboard, asOf }) {
  const rows = leaderboard?.rows || [];
  const [metric, setMetric] = useState(leaderboard?.metric || "followers");
  const [platform, setPlatform] = useState("all");
  const [statsWindow, setStatsWindow] = useState("30d");
  const [expanded, setExpanded] = useState(null);
  const [modalOpen, setModalOpen] = useState(false);
  const showAllRef = useRef(null);

  // The API sends one row per account (platform "all") plus the per-platform rows it
  // aggregated; ranking is shared with the card's own filter, so both always agree.
  const platformRows = useMemo(() => (rows || []).flatMap((row) => row.platforms || []), [rows]);
  const ordered = useMemo(() => rankRows(rows, metric, platform, statsWindow), [rows, metric, platform, statsWindow]);
  const { visible, hasMore } = leaderboardVisibleRows(ordered);
  // Every chip stays available so a platform with no data is a visible, testable empty
  // state instead of a chip that silently disappears.
  const availablePlatforms = ["all", ...PLATFORMS];
  const asOfText = asOf ? new Date(asOf).toLocaleString("en-GB", { timeZone: "Asia/Colombo" }) : null;
  const metricLabel = leaderboardMetricLabel(metric, platform);
  const notice = leaderboard?.metricNotice || null;
  const windowLabel = statsWindow === "30d" ? "last 30 days" : "all scraped posts";

  const closeModal = () => {
    setModalOpen(false);
    // Focus returns to the button that opened it.
    showAllRef.current?.focus();
  };

  return (
    <div className="glass-panel leaderboard-card" style={{ padding: "24px", position: "relative", zIndex: 1 }} data-testid="leaderboard-card">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px", flexWrap: "wrap", gap: "8px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <Users size={18} color="var(--accent-purple)" />
          <h3 style={{ fontSize: "16px", fontWeight: "700" }}>Presenter &amp; Talent Leaderboard</h3>
        </div>
        <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
          {asOfText ? `as of ${asOfText}, Sri Lanka time` : "no scan yet"}
        </span>
      </div>
      <p data-testid="leaderboard-subtitle" style={{ fontSize: "11px", color: "var(--text-muted)", marginBottom: "12px" }}>
        Creator / Account{leaderboard?.accounts ? ` · ${leaderboard.accounts} accounts` : ""} · Stats: {windowLabel}
      </p>

      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginBottom: "12px", alignItems: "center" }}>
        <RankSelect
          label="Rank by"
          value={metric}
          testId="leaderboard-metric"
          buttonTestId="leaderboard-metric-listbox"
          options={LEADERBOARD_METRICS.map((entry) => ({
            value: entry.key,
            label: leaderboardMetricLabel(entry.key, platform),
          }))}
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
                background: platform === key ? "rgba(var(--accent-2-rgb),0.18)" : "transparent",
                border: `1px solid ${platform === key ? "rgba(var(--accent-2-rgb),0.45)" : "var(--border-subtle)"}`,
                color: platform === key ? "#e9d5ff" : "var(--text-muted)",
              }}
            >
              {key === "all" ? "All" : PLATFORM_LABELS[key]}
            </button>
          ))}
        </div>
        <div data-testid="leaderboard-stats-window" style={{ display: "flex", alignItems: "center", gap: "4px" }}>
          <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>Stats:</span>
          {STATS_WINDOWS.map((option) => (
            <button
              key={option.key}
              type="button"
              onClick={() => setStatsWindow(option.key)}
              aria-pressed={statsWindow === option.key}
              data-testid={`leaderboard-stats-window-${option.key}`}
              style={{
                fontSize: "10px", fontWeight: "700", padding: "4px 8px", borderRadius: "6px", cursor: "pointer",
                background: statsWindow === option.key ? "rgba(56,189,248,0.16)" : "transparent",
                border: `1px solid ${statsWindow === option.key ? "rgba(56,189,248,0.45)" : "var(--border-subtle)"}`,
                color: statsWindow === option.key ? "#bae6fd" : "var(--text-muted)",
                whiteSpace: "nowrap",
              }}
            >
              {option.label}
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
        // The list owns the scroll: above 1180px it fills the grid row so both cards match,
        // and the card height never changes when a row expands. The fixed 520px height stays
        // at 1180px and below, where the cards stack.
        <div
          className="leaderboard-rows"
          data-testid="leaderboard-rows"
          style={{ display: "flex", flexDirection: "column", gap: "6px", paddingRight: "2px" }}
        >
          {visible.map((row) => {
            const key = `${row.account}::${row.platform}`;
            return (
              <LeaderboardRow
                key={key}
                row={row}
                metric={metric}
                platformRows={platformRows}
                statsWindow={statsWindow}
                open={expanded === key}
                onToggle={() => setExpanded(expanded === key ? null : key)}
              />
            );
          })}
        </div>
      )}

      {hasMore && (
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
          platform={platform}
          statsWindow={statsWindow}
          onClose={closeModal}
        />
      )}
    </div>
  );
}

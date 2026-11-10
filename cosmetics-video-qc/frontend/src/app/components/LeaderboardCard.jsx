"use client";

import { useMemo, useState } from "react";
import { ChevronDown, Users } from "lucide-react";

import {
  LEADERBOARD_METRICS,
  PLATFORMS,
  PLATFORM_LABELS,
  formatCompact,
  formatRate,
  rankRows,
} from "@/lib/leaderboard";

/**
 * P13 — Presenter & Talent leaderboard, ranked by ACCOUNT (not by face).
 *
 * Face++ is gone, so the column is "Creator / Account" and the board ranks the accounts we
 * track from public data, with our own page highlighted. Ranking, ties and "unknown last"
 * come from `lib/leaderboard.js`; this component only renders and filters.
 */
const DEFAULT_METRIC = "followers";

function metricCell(row, metric) {
  const value = row.rankValue;
  switch (metric) {
    case "engagementPerView":
      return formatRate(value);
    case "postsPerWeek":
      return value === null ? "--" : Number(value).toFixed(1);
    case "followerGrowth":
      return value === null ? "--" : `${value > 0 ? "+" : ""}${formatCompact(value)}`;
    default:
      return formatCompact(value);
  }
}

/** This row is already one (account, platform) pair; siblings come from the whole payload. */
function platformReels(row, allRows) {
  const siblings = (allRows || []).filter((entry) => entry.account === row.account);
  return PLATFORMS.map((platform) => {
    const entry = siblings.find((item) => item.platform === platform);
    return `${PLATFORM_LABELS[platform]} ${entry ? entry.reels : "--"}`;
  }).join(" · ");
}

export default function LeaderboardCard({ leaderboard, asOf }) {
  const [metric, setMetric] = useState(DEFAULT_METRIC);
  const [platform, setPlatform] = useState("all");
  const [expanded, setExpanded] = useState(null);
  const [showAll, setShowAll] = useState(false);

  const rows = leaderboard?.rows || [];
  // One ranking rule for the server build and the "Rank by" selector.
  const ordered = useMemo(() => rankRows(rows, metric, platform), [rows, metric, platform]);
  const visible = showAll ? ordered : ordered.slice(0, 10);
  const availablePlatforms = ["all", ...PLATFORMS.filter((key) => rows.some((row) => row.platform === key))];
  const asOfText = asOf ? new Date(asOf).toLocaleString("en-GB", { timeZone: "Asia/Colombo" }) : null;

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

      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginBottom: "12px" }}>
        <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "11px", color: "var(--text-muted)" }}>
          Rank by
          <select
            value={metric}
            onChange={(event) => setMetric(event.target.value)}
            data-testid="leaderboard-metric"
            style={{ background: "rgba(255,255,255,0.05)", color: "#fff", border: "1px solid var(--border-subtle)", borderRadius: "7px", fontSize: "11px", padding: "4px 6px" }}
          >
            {LEADERBOARD_METRICS.map((entry) => (
              <option key={entry.key} value={entry.key}>{entry.label}</option>
            ))}
          </select>
        </label>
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

      {visible.length === 0 ? (
        <div style={{ padding: "36px 20px", textAlign: "center", borderRadius: "10px", background: "rgba(0,0,0,0.18)", border: "1px dashed var(--border-subtle)" }} data-testid="leaderboard-empty">
          <p style={{ fontSize: "13px", fontWeight: "600", color: "#fff" }}>No accounts to rank yet</p>
          <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "4px" }}>Run a scan on Competitor Intel to load public post counts.</p>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "6px" }} data-testid="leaderboard-rows">
          {visible.map((row) => {
            const key = `${row.account}::${row.platform}`;
            const isOpen = expanded === key;
            return (
              <div key={key} style={{ borderRadius: "8px", background: row.isOwn ? "rgba(244,63,94,0.07)" : "rgba(255,255,255,0.03)", border: `1px solid ${row.isOwn ? "rgba(244,63,94,0.3)" : "var(--border-subtle)"}` }}>
                <button
                  type="button"
                  onClick={() => setExpanded(isOpen ? null : key)}
                  aria-expanded={isOpen}
                  data-testid="leaderboard-row"
                  style={{ width: "100%", display: "grid", gridTemplateColumns: "34px minmax(0,1fr) 90px 74px 24px", alignItems: "center", gap: "8px", padding: "9px 10px", background: "transparent", border: "none", cursor: "pointer", textAlign: "left", color: "inherit" }}
                >
                  <span style={{ fontSize: "11px", fontWeight: "800", color: row.rank ? "#fff" : "var(--text-muted)" }}>{row.rank ?? "--"}</span>
                  <span style={{ minWidth: 0 }}>
                    <span style={{ display: "block", fontSize: "12px", fontWeight: "700", color: "#fff", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {row.account}{row.isOwn ? " (us)" : ""}
                    </span>
                    <span style={{ display: "block", fontSize: "10px", color: "var(--text-muted)" }}>{row.platformLabel || PLATFORM_LABELS[row.platform]}</span>
                  </span>
                  <span style={{ fontSize: "12px", fontWeight: "700", color: "#a5f3fc", textAlign: "right" }}>{metricCell(row, metric)}</span>
                  <span style={{ fontSize: "10px", color: "var(--text-muted)", textAlign: "right" }}>{row.reels} reels</span>
                  <ChevronDown size={14} style={{ transform: isOpen ? "rotate(180deg)" : "none", transition: "transform 0.15s ease", color: "var(--text-muted)" }} />
                </button>
                {isOpen && (
                  <div style={{ padding: "0 12px 12px", fontSize: "11px", color: "var(--text-secondary)" }} data-testid="leaderboard-detail">
                    <p>{platformReels(row, rows)}</p>
                    <p style={{ marginTop: "4px" }}>
                      Median views {formatCompact(row.medianViews)} · Avg likes {formatCompact(row.avgLikes)} · Avg comments {formatCompact(row.avgComments)} · Avg shares {formatCompact(row.avgShares)}
                    </p>
                    <p style={{ marginTop: "4px" }}>
                      Engagement/view {formatRate(row.engagementPerView)} · per follower {formatRate(row.engagementPerFollower)} · {row.postsPerWeek === null ? "--" : row.postsPerWeek} posts/week
                    </p>
                    <p style={{ marginTop: "4px" }}>
                      Followers {formatCompact(row.followers)} · growth {row.followerGrowth === null ? "--" : `${row.followerGrowth > 0 ? "+" : ""}${formatCompact(row.followerGrowth)}`}
                    </p>
                    {(row.topReels || []).length > 0 && (
                      <ol style={{ margin: "6px 0 0 16px", padding: 0 }}>
                        {row.topReels.slice(0, 3).map((reel) => (
                          <li key={reel.url}>
                            <a href={reel.url} target="_blank" rel="noreferrer" style={{ color: "#a5f3fc" }}>
                              {reel.views === null ? "--" : formatCompact(reel.views)} views{reel.caption ? ` · ${String(reel.caption).slice(0, 40)}` : ""}
                            </a>
                          </li>
                        ))}
                      </ol>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {ordered.length > 10 && (
        <button
          type="button"
          onClick={() => setShowAll((value) => !value)}
          data-testid="leaderboard-show-all"
          style={{ marginTop: "10px", width: "100%", padding: "8px", borderRadius: "8px", background: "rgba(255,255,255,0.04)", border: "1px solid var(--border-subtle)", color: "#fff", fontSize: "11px", fontWeight: "600", cursor: "pointer" }}
        >
          {showAll ? "Show top 10" : `Show all (${ordered.length})`}
        </button>
      )}
    </div>
  );
}

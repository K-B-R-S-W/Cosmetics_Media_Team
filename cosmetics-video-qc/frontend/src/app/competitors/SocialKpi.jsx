"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, BarChart3, ChevronsUpDown, ExternalLink, RefreshCw, Sparkles, Upload } from "lucide-react";

import { LEADERBOARD_METRICS, formatCompact, formatRate } from "@/lib/leaderboard";
import { IMPORTED_METRICS, kpiColumnValues, mergeMonthOptions, monthLabel } from "@/lib/socialKpi";
import { COMPARE_SORT_OPTIONS, compareBarsByPlatform, compareHeaderState, comparePlatforms, rankCompareRows } from "@/lib/socialKpiCompare";
import ForecastBars from "../components/ForecastBars";
import KpiImportDialog from "./KpiImportDialog";

/**
 * P14 — the monthly Social KPI view (third tab on Competitor Intel).
 *
 * PUBLIC numbers come from the scraped profile snapshots and posts; PRIVATE numbers come
 * from the CSV uploader and are labelled "Imported (CSV)". The deck's Forecast vs Actual
 * slide is reproduced per account with an editable target. No account is ever logged into.
 */
/** [metric, rows] pairs from a plain object (JSON) or a Map, so both shapes render. */
function importedEntries(row) {
  const metrics = row?.imported?.[0]?.metrics;
  if (!metrics) return [];
  const entries = metrics instanceof Map ? [...metrics.entries()] : Object.entries(metrics || {});
  return entries.filter(([, list]) => Array.isArray(list) && list.length > 0);
}
function monthShort(label) {
  return String(label || "").split(" ")[0].slice(0, 3);
}

function formatRefreshDate(value) {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return "unknown";
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Colombo",
  }).format(parsed);
}

function CompareView({
  rows = [],
  ownAccounts = 0,
  platform,
  onPlatform,
  sortKey,
  sortDir,
  onSort,
}) {
  const visible = rankCompareRows(rows || [], { platform, sortKey, sortDir });
  const platforms = comparePlatforms(rows || []);
  const bars = compareBarsByPlatform(visible);
  const accent = "#f43f5e";

  if (ownAccounts === 0) {
    return (
      <div data-testid="compare-no-own" style={{ padding: "36px 20px", textAlign: "center", borderRadius: "10px", background: "rgba(0,0,0,0.18)", border: "1px dashed var(--border-subtle)" }}>
        <p style={{ fontSize: "13px", fontWeight: "600", color: "#fff" }}>Add our brands in Settings &gt; Our brands.</p>
        <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "4px" }}>
          The compare view needs at least one of our brands to highlight.
        </p>
      </div>
    );
  }
  if (!(rows || []).length) {
    return (
      <div data-testid="compare-empty" style={{ padding: "36px 20px", textAlign: "center", borderRadius: "10px", background: "rgba(0,0,0,0.18)", border: "1px dashed var(--border-subtle)" }}>
        <p style={{ fontSize: "13px", fontWeight: "600", color: "#fff" }}>No social KPIs to compare for this month.</p>
      </div>
    );
  }

  const header = (key, label) => {
    if (key === "rank") {
      return (
        <th key={key} scope="col" className="kpi-plain-th">
          {label}
        </th>
      );
    }
    const state = compareHeaderState(key, sortKey, sortDir);
    const Icon = state.active ? (state.direction === "asc" ? ArrowUp : ArrowDown) : ChevronsUpDown;
    return (
      <th key={key} scope="col" aria-sort={state.ariaSort} className="kpi-sort-th">
        <button
          type="button"
          onClick={() => onSort(key)}
          data-testid={`compare-sort-${key}`}
          data-sort-dir={state.direction || "none"}
          aria-label={`Sort by ${label}${state.active ? (state.direction === "desc" ? " descending" : " ascending") : ""}`}
          className={`kpi-sort-btn${state.active ? " is-active" : ""}`}
        >
          <span>{label}</span>
          <Icon size={12} className="kpi-sort-icon" aria-hidden="true" />
        </button>
      </th>
    );
  };

  return (
    <div data-testid="compare-view">
      <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap", marginBottom: "14px" }}>
        <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>Platform</span>
        <select
          aria-label="Compare platform filter"
          data-testid="compare-platform"
          value={platform}
          onChange={(event) => onPlatform(event.target.value)}
          style={{ padding: "5px 8px", borderRadius: "7px", background: "rgba(255,255,255,0.05)", color: "#fff", border: "1px solid var(--border-subtle)", fontSize: "11px" }}
        >
          <option value="all">All platforms</option>
          {platforms.map((key) => (
            <option key={key} value={key}>{key.charAt(0).toUpperCase() + key.slice(1)}</option>
          ))}
        </select>
        <span style={{ fontSize: "11px", color: "var(--text-muted)" }} data-testid="compare-count">
          {visible.length} visible
        </span>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 300px), 1fr))", gap: "12px", marginBottom: "18px" }} data-testid="compare-charts">
        {bars.map((group) => (
          <div key={group.platform} className="glass-panel" style={{ padding: "12px", minWidth: 0 }} data-testid={`compare-chart-${group.platform}`}>
            <p style={{ fontSize: "12px", fontWeight: "700", color: "#fff", marginBottom: "8px" }}>
              {group.label} · {group.metric === "subscribers" ? "subscribers" : "followers"}
            </p>
            <div style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
              {group.bars.map((bar) => (
                <div key={bar.account} style={{ display: "grid", gridTemplateColumns: "minmax(70px, 120px) minmax(0, 1fr) auto", gap: "8px", alignItems: "center", fontSize: "10px", minWidth: 0 }}>
                  <span title={bar.account} style={{ color: bar.isOwn ? accent : "var(--text-secondary)", fontWeight: bar.isOwn ? "800" : "500", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {bar.account}
                  </span>
                  <span style={{ height: "8px", borderRadius: "999px", background: "rgba(255,255,255,0.05)", overflow: "hidden", minWidth: 0 }}>
                    <span
                      data-testid={bar.isOwn ? "compare-bar-own" : "compare-bar"}
                      data-account={bar.account}
                      style={{ display: "block", width: `${bar.percent}%`, height: "100%", borderRadius: "999px", background: bar.isOwn ? accent : "rgba(148,163,184,0.55)" }}
                    />
                  </span>
                  <span style={{ color: "#fff", fontWeight: "700" }}>{formatCompact(bar.value)}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      <div style={{ overflowX: "auto" }} data-testid="compare-table-scroll">
        <table style={{ width: "100%", minWidth: "820px", borderCollapse: "collapse", fontSize: "11px" }} data-testid="compare-table">
          <thead>
            <tr style={{ color: "var(--text-muted)", textAlign: "left" }}>
              {header("rank", "Rank")}
              {header("account", "Account")}
              {header("platform", "Platform")}
              <th scope="col" className="kpi-plain-th">Refreshed</th>
              {header("followers", "Followers")}
              {header("subscribers", "Subscribers")}
              {header("change", "Change")}
              {header("cadence", "Posts/week vs target")}
              {header("format", "Format mix")}
              {header("engagement", "Engagement")}
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => {
              const values = kpiColumnValues(row);
              return (
              <tr
                key={`${row.account}-${row.platform}`}
                data-testid="compare-row"
                data-own={row.isOwn ? "true" : "false"}
                data-rank={row.rank}
                style={{
                  borderTop: "1px solid var(--border-subtle)", color: "var(--text-secondary)",
                  background: row.isOwn ? "rgba(244,63,94,0.10)" : "transparent",
                  boxShadow: row.isOwn ? `inset 3px 0 0 ${accent}` : "none",
                }}
              >
                <td style={{ padding: "7px 8px", fontWeight: "800", color: "#fff" }}>{row.rank}</td>
                <td style={{ padding: "7px 8px", fontWeight: row.isOwn ? "800" : "600", color: row.isOwn ? accent : "#fff" }}>
                  {row.account}{row.isOwn ? " (us)" : ""}
                </td>
                <td style={{ padding: "9px 10px" }}><span style={{ fontSize: "9px", fontWeight: "800", padding: "2px 7px", borderRadius: "999px", background: "rgba(168,85,247,0.14)", color: "#e9d5ff", border: "1px solid rgba(168,85,247,0.30)" }}>{row.platformLabel}</span></td>
                <td data-testid="compare-refreshed" style={{ padding: "7px 8px", whiteSpace: "nowrap", color: row.hasSnapshotThisMonth === false ? "#fcd34d" : "var(--text-muted)" }}>
                  {row.lastSnapshotAt ? formatRefreshDate(row.lastSnapshotAt) : "never"}
                  {row.hasSnapshotThisMonth === false && (
                    <span style={{ display: "block", fontSize: "9px" }}>no snapshot this month</span>
                  )}
                </td>
                <td data-testid="compare-followers" style={{ padding: "7px 8px", color: values.followers === null ? "var(--text-muted)" : "#fff", fontWeight: "700", whiteSpace: "nowrap" }}>
                  {values.followers === null ? "--" : formatCompact(values.followers)}
                </td>
                <td data-testid="compare-subscribers" style={{ padding: "7px 8px", color: values.subscribers === null ? "var(--text-muted)" : "#fff", fontWeight: "700", whiteSpace: "nowrap" }}>
                  {values.subscribers === null ? "--" : formatCompact(values.subscribers)}
                </td>
                <td style={{ padding: "9px 10px", color: row.change === null ? "var(--text-muted)" : row.change >= 0 ? "#34d399" : "#fca5a5" }}>
                  {row.change === null ? "--" : `${row.change > 0 ? "+" : ""}${formatCompact(row.change)}`}
                </td>
                <td style={{ padding: "7px 8px" }} data-testid="compare-cadence">
                  {row.postsTracked === false ? (
                    <span style={{ color: "var(--text-muted)" }} title="No posts are scraped for this platform, so a post count would be a false zero">
                      --
                      <span style={{ display: "block", fontSize: "9px" }}>posts not tracked</span>
                    </span>
                  ) : (
                    <>
                      {row.cadence?.perWeek ?? 0} / {row.cadence?.targetPerWeek ?? 0}
                      <span style={{ display: "block", fontSize: "9px", color: row.cadence?.onTarget ? "#34d399" : "var(--text-muted)" }}>
                        {row.cadence?.posts ?? 0} posts
                      </span>
                    </>
                  )}
                </td>
                <td style={{ padding: "9px 10px" }}>{row.mixLabel}</td>
                <td style={{ padding: "9px 10px" }}>{formatRate(row.engagement, 2)}</td>
              </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function SocialKpi({ accounts = [] }) {
  const [data, setData] = useState({ rows: [], months: [], month: null, targetPerWeek: 5 });
  const [month, setMonth] = useState(null);
  const [monthOptions, setMonthOptions] = useState([]);
  // P20: own view by default; compare is a separate view model from the same response.
  const [view, setView] = useState("own");
  const [comparePlatform, setComparePlatform] = useState("all");
  const [compareSortKey, setCompareSortKey] = useState("followers");
  const [compareSortDir, setCompareSortDir] = useState("desc");
  const [targetWeek, setTargetWeek] = useState(5);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [importOpen, setImportOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const query = new URLSearchParams();
      if (month) query.set("month", month);
      query.set("targetPerWeek", String(targetWeek));
      const response = await fetch(`/api/competitors/kpi?${query.toString()}`);
      const json = await response.json();
      if (!response.ok) throw new Error(json.error || "Could not load the KPIs");
      if (!Array.isArray(json.months) || json.months.length === 0) {
        throw new Error("The KPI service returned no months. Check the deployment environment (Supabase URL and service role key).");
      }
      setData(json);
      setMonthOptions((current) => mergeMonthOptions(current, json.months, json.month));
      if (!month && json.month) setMonth(json.month);
      setError(null);
    } catch (loadError) {
      setError(loadError.message);
    } finally {
      setLoading(false);
    }
  }, [month, targetWeek]);

  useEffect(() => { load(); }, [load]);

  const rows = data.rows || [];
  const compareRows = data.compareRows || [];
  const months = data.months || [];
  const activeMonth = month || data.month;

  // P34 UI: compact summary for the Our brands view (display only, same row data).
  const knownTargets = rows.map((row) => row.target?.target).filter((value) => Number.isFinite(value));
  const targetSum = knownTargets.reduce((sum, value) => sum + value, 0);
  const followerSum = rows.reduce((sum, row) => sum + (Number(row.monthEndValue) || 0), 0);
  const changeSum = rows.reduce((sum, row) => sum + (Number(row.change) || 0), 0);
  const postsSum = rows.reduce((sum, row) => sum + (Number(row.cadence?.posts) || 0), 0);
  const plannedSum = rows.reduce((sum, row) => sum + Math.round((Number(row.cadence?.targetPerWeek) || 0) * 4), 0);
  const achieved = targetSum > 0 ? followerSum / targetSum : null;
  const boostPosts = rows
    .flatMap((row) => (row.boostCandidates || []).map((post) => ({ ...post, row })))
    .sort((a, b) => (b.interactions ?? -1) - (a.interactions ?? -1))
    .slice(0, 5);
  const hasImported = rows.some((row) => importedEntries(row).length > 0);
  const summaryTiles = [
    { label: "Total followers", value: formatCompact(followerSum), sub: `${rows.length} account${rows.length === 1 ? "" : "s"} tracked` },
    { label: "Net change", value: `${changeSum >= 0 ? "+" : ""}${formatCompact(changeSum)}`, sub: "vs previous month", tone: changeSum >= 0 ? "#34d399" : "#fca5a5" },
    { label: "Target achievement", value: achieved === null ? "--" : `${Math.round(achieved * 100)}%`, sub: targetSum > 0 ? `${formatCompact(followerSum)} of ${formatCompact(targetSum)}` : "No target set" },
    { label: "Posts this month", value: String(postsSum), sub: plannedSum > 0 ? `target ${plannedSum}` : "no cadence target" },
  ];

  const toggleCompareSort = (key) => {
    if (key === compareSortKey) {
      setCompareSortDir((current) => (current === "desc" ? "asc" : "desc"));
      return;
    }
    setCompareSortKey(key);
    setCompareSortDir(key === "account" || key === "platform" ? "asc" : "desc");
  };

  // One deck-style chart per (account, platform) that has a target or a reading this month.
  const charts = useMemo(
    () => rows
      .map((row) => {
        const entries = months.map((key) => {
          const point = (row.series || []).find((entry) => entry.month === key);
          const target = key === activeMonth ? row.target?.target ?? null : null;
          return {
            month: key,
            label: monthShort(monthLabel(key)),
            target,
            actual: point?.value ?? null,
            achieved: target && point ? point.value / target : null,
          };
        });
        const monthTarget = row.target?.target ?? null;
        // Only the selected month has targets, so the chart shows the whole series and marks the target.
        entries[entries.length - 1] = {
          ...entries[entries.length - 1],
          target: monthTarget,
          achieved: monthTarget && row.monthEndValue !== null ? row.monthEndValue / monthTarget : null,
        };
        return { row, entries };
      })
      .filter(({ row }) => row.monthEndValue !== null || row.target?.target !== null)
      .slice(0, 4),
    [rows, months, activeMonth],
  );

  const saveTarget = async (row) => {
    setSaving(true);
    try {
      const response = await fetch("/api/competitors/kpi/targets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ account: row.account, platform: row.platform, metric: row.metric, month: activeMonth, target: draft }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || "Could not save the target");
      setEditing(null);
      setDraft("");
      await load();
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setSaving(false);
    }
  };

  const openImport = () => {
    setImportOpen(true);
  };

  return (
    <div data-testid="social-kpi">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", flexWrap: "wrap", marginBottom: "16px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <BarChart3 size={17} color="#f472b6" />
          <h3 style={{ fontSize: "15px", fontWeight: "800", color: "#fff" }}>Social KPI</h3>
          <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>{monthLabel(activeMonth)}</span>
        </div>
        <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
          <div role="group" aria-label="Social KPI view" style={{ display: "inline-flex", borderRadius: "8px", overflow: "hidden", border: "1px solid var(--border-subtle)" }}>
            <button
              type="button"
              data-testid="kpi-view-own"
              aria-pressed={view === "own"}
              onClick={() => setView("own")}
              style={{
                fontSize: "11px", fontWeight: "700", padding: "6px 10px", cursor: "pointer",
                background: view === "own" ? "rgba(244,63,94,0.18)" : "transparent",
                color: view === "own" ? "#fda4af" : "var(--text-muted)", border: 0,
              }}
            >
              Our brands
            </button>
            <button
              type="button"
              data-testid="kpi-view-compare"
              aria-pressed={view === "compare"}
              onClick={() => setView("compare")}
              style={{
                fontSize: "11px", fontWeight: "700", padding: "6px 10px", cursor: "pointer",
                background: view === "compare" ? "rgba(244,63,94,0.18)" : "transparent",
                color: view === "compare" ? "#fda4af" : "var(--text-muted)", border: 0,
                borderLeft: "1px solid var(--border-subtle)",
              }}
            >
              Compare with competitors
            </button>
          </div>
          <label style={{ fontSize: "11px", color: "var(--text-muted)", display: "flex", alignItems: "center", gap: "5px" }}>
            Month
            <select value={activeMonth || ""} onChange={(event) => setMonth(event.target.value)} data-testid="kpi-month" style={{ background: "rgba(255,255,255,0.05)", color: "#fff", border: "1px solid var(--border-subtle)", borderRadius: "6px", padding: "4px 6px", fontSize: "11px" }}>
              {(monthOptions.length ? monthOptions : [activeMonth]).filter(Boolean).map((key) => (
                <option key={key} value={key}>{monthLabel(key)}</option>
              ))}
            </select>
          </label>
          <label style={{ fontSize: "11px", color: "var(--text-muted)", display: "flex", alignItems: "center", gap: "5px" }}>
            Target/week
            <input type="number" min="1" max="14" value={targetWeek} onChange={(event) => setTargetWeek(Number(event.target.value) || 5)} data-testid="kpi-cadence-target" style={{ width: "58px", background: "rgba(255,255,255,0.05)", color: "#fff", border: "1px solid var(--border-subtle)", borderRadius: "6px", padding: "4px 6px", fontSize: "11px" }} />
          </label>
          <button type="button" onClick={openImport} data-testid="kpi-import-open" style={{ fontSize: "11px", fontWeight: "700", padding: "5px 10px", borderRadius: "7px", cursor: "pointer", background: "rgba(244,63,94,0.14)", border: "1px solid rgba(244,63,94,0.4)", color: "#fda4af", display: "inline-flex", alignItems: "center", gap: "5px" }}>
            <Upload size={12} /> Import CSV
          </button>
          <button type="button" onClick={load} disabled={loading} aria-label="Reload the KPIs" style={{ fontSize: "11px", padding: "5px 8px", borderRadius: "7px", cursor: "pointer", background: "transparent", border: "1px solid var(--border-subtle)", color: "var(--text-muted)" }}>
            <RefreshCw size={12} />
          </button>
        </div>
      </div>

      <p style={{ fontSize: "10px", color: "var(--text-muted)", marginBottom: "14px" }}>
        Scraped (public) from the last profile snapshot of the month · Imported (CSV) from your export · no account login is used anywhere.
      </p>

      {!error && view === "own" && rows.length > 0 && (
        <div data-testid="kpi-summary" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 180px), 1fr))", gap: "12px", marginBottom: "18px" }}>
          {summaryTiles.map((tile) => (
            <div key={tile.label} className="glass-panel" style={{ padding: "13px 15px", minWidth: 0 }}>
              <p style={{ fontSize: "10px", fontWeight: "800", textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--text-muted)" }}>{tile.label}</p>
              <p style={{ fontSize: "20px", fontWeight: "800", color: tile.tone || "#fff", marginTop: "3px" }}>{tile.value}</p>
              <p style={{ fontSize: "10px", color: "var(--text-muted)", marginTop: "1px", overflowWrap: "anywhere" }}>{tile.sub}</p>
            </div>
          ))}
        </div>
      )}

      {error ? (
        <div data-testid="kpi-error-state" style={{ padding: "28px 20px", textAlign: "center", borderRadius: "10px", background: "rgba(127,29,29,0.18)", border: "1px solid rgba(248,113,113,0.35)" }}>
          <p style={{ fontSize: "13px", fontWeight: "700", color: "#fca5a5" }}>Social KPI could not load</p>
          <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "4px" }} data-testid="kpi-error-message">{error}</p>
          <button type="button" onClick={load} style={{ marginTop: "10px", fontSize: "11px", fontWeight: "700", padding: "6px 12px", borderRadius: "7px", background: "rgba(244,63,94,0.16)", border: "1px solid rgba(244,63,94,0.4)", color: "#fda4af", cursor: "pointer" }}>
            Retry
          </button>
        </div>
      ) : view === "compare" ? (
        <CompareView
          rows={compareRows}
          ownAccounts={data.ownAccounts ?? 0}
          platform={comparePlatform}
          onPlatform={setComparePlatform}
          sortKey={compareSortKey}
          sortDir={compareSortDir}
          onSort={toggleCompareSort}
        />
      ) : rows.length === 0 ? (
        <div data-testid="kpi-empty" style={{ padding: "36px 20px", textAlign: "center", borderRadius: "10px", background: "rgba(0,0,0,0.18)", border: "1px dashed var(--border-subtle)" }}>
          <p style={{ fontSize: "13px", fontWeight: "600", color: "#fff" }}>
            {data.ownAccounts === 0 ? "Add our brands in Settings > Our brands." : `No social KPIs for ${monthLabel(activeMonth)}`}
          </p>
          <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "4px" }}>
            {data.ownAccounts === 0 ? "The Social KPI view only lists our own brands." : "Run a scan, or import an export with the button above."}
          </p>
        </div>
      ) : (
        <>
          {/* Deck-style Forecast vs Actual, one chart per account/platform. */}
          {charts.length > 0 && (
            <div data-testid="kpi-charts" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))", gap: "14px", marginBottom: "22px" }}>
              {charts.map(({ row, entries }) => (
                <div key={`${row.account}-${row.platform}-chart`} className="glass-panel" style={{ padding: "16px", minWidth: 0 }} data-testid="kpi-chart">
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap", marginBottom: "6px" }}>
                    <div style={{ minWidth: 0 }}>
                      <p style={{ fontSize: "12px", fontWeight: "800", color: "#fff" }}>{row.account}</p>
                      <p style={{ fontSize: "10px", color: "var(--text-muted)" }}>
                        {row.metric === "subscribers" ? "Subscribers" : "Followers"} · forecast vs actual
                      </p>
                    </div>
                    <span style={{ fontSize: "9px", fontWeight: "800", padding: "3px 8px", borderRadius: "999px", background: "rgba(168,85,247,0.16)", color: "#e9d5ff", border: "1px solid rgba(168,85,247,0.35)" }}>
                      {row.platformLabel}
                    </span>
                  </div>
                  <ForecastBars entries={entries} label={row.metric} account={row.account} platformLabel={row.platformLabel} />
                </div>
              ))}
            </div>
          )}

          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "11px" }} data-testid="kpi-table">
              <thead>
                <tr style={{ color: "var(--text-muted)", textAlign: "left", fontSize: "10px", textTransform: "uppercase", letterSpacing: "0.04em" }}>
                  <th style={{ padding: "8px 10px" }}>Account</th>
                  <th style={{ padding: "8px 10px" }}>Platform</th>
                  <th style={{ padding: "8px 10px" }}>Month-end</th>
                  <th style={{ padding: "8px 10px" }}>Change</th>
                  <th style={{ padding: "8px 10px" }}>Target</th>
                  <th style={{ padding: "8px 10px" }}>Cadence</th>
                  <th style={{ padding: "8px 10px" }}>Format mix</th>
                  {hasImported && <th style={{ padding: "8px 10px" }}>Imported (CSV)</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={`${row.account}-${row.platform}`} data-testid="kpi-row" className="list-item-hover" style={{ borderTop: "1px solid var(--border-subtle)", color: "var(--text-secondary)", background: row.isOwn ? "rgba(244,63,94,0.05)" : "transparent" }}>
                    <td style={{ padding: "9px 10px", color: "#fff", fontWeight: "700" }}>{row.account}</td>
                    <td style={{ padding: "9px 10px" }}>
                      {row.platformLabel}
                      <span data-testid="kpi-last-refreshed" style={{ display: "block", fontSize: "9px", color: row.hasSnapshotThisMonth === false ? "#fcd34d" : "var(--text-muted)" }}>
                        Last refreshed: {row.lastSnapshotAt ? formatRefreshDate(row.lastSnapshotAt) : "never"}
                      </span>
                      {row.hasSnapshotThisMonth === false && (
                        <span data-testid="kpi-stale-hint" style={{ display: "block", fontSize: "9px", color: "#fcd34d" }}>
                          No snapshot this month
                        </span>
                      )}
                    </td>
                    <td style={{ padding: "9px 10px" }}>
                      <span style={{ color: "#fff", fontWeight: "700" }} data-testid="kpi-month-end">{formatCompact(row.monthEndValue)}</span>
                      <span style={{ display: "block", fontSize: "9px", color: "var(--text-muted)" }}>Scraped (public) · {row.metric}</span>
                    </td>
                    <td style={{ padding: "9px 10px", color: row.change === null ? "var(--text-muted)" : row.change >= 0 ? "#34d399" : "#fca5a5" }}>
                      {row.change === null ? "--" : `${row.change > 0 ? "+" : ""}${formatCompact(row.change)}`}
                      {row.changePercent !== null && row.changePercent !== undefined ? ` (${formatRate(row.changePercent, 1)})` : ""}
                    </td>
                    <td style={{ padding: "9px 10px" }}>
                      {editing === `${row.account}-${row.platform}` ? (
                        <span style={{ display: "inline-flex", gap: "4px" }}>
                          <input value={draft} onChange={(event) => setDraft(event.target.value)} aria-label="Target value" data-testid="kpi-target-input" style={{ width: "80px", background: "rgba(255,255,255,0.06)", color: "#fff", border: "1px solid var(--border-subtle)", borderRadius: "5px", padding: "2px 5px", fontSize: "11px" }} />
                          <button type="button" disabled={saving} onClick={() => saveTarget(row)} data-testid="kpi-target-save" style={{ fontSize: "10px", padding: "2px 6px", borderRadius: "5px", background: "rgba(52,211,153,0.16)", border: "1px solid rgba(52,211,153,0.4)", color: "#6ee7b7", cursor: "pointer" }}>Save</button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setEditing(`${row.account}-${row.platform}`);
                            setDraft(row.target?.target === null || row.target?.target === undefined ? "" : String(row.target.target));
                          }}
                          data-testid="kpi-target-edit"
                          title="Type the Forecast target for this month"
                          style={{ fontSize: "11px", background: "transparent", border: "1px dashed var(--border-subtle)", borderRadius: "5px", padding: "2px 7px", color: row.target?.target ? "#fff" : "var(--text-muted)", cursor: "pointer" }}
                        >
                          {row.target?.target === null || row.target?.target === undefined ? "Add target" : `${formatCompact(row.target.target)} · ${row.target.achieved === null ? "--" : `${Math.round(row.target.achieved * 100)}%`}`}
                        </button>
                      )}
                    </td>
                    <td style={{ padding: "9px 10px" }}>
                      {row.cadence.perWeek}/week
                      <span style={{ display: "block", fontSize: "9px", color: row.cadence.onTarget ? "#34d399" : "#fca5a5" }}>
                        target {row.cadence.minimumPerWeek}-{row.cadence.targetPerWeek} · {row.cadence.posts} post{row.cadence.posts === 1 ? "" : "s"}
                      </span>
                    </td>
                    <td style={{ padding: "9px 10px", whiteSpace: "nowrap" }}>
                      reel {row.cadence.mix.reel} · carousel {row.cadence.mix.carousel} · photo {row.cadence.mix.photo}
                    </td>
                    {hasImported && <td style={{ padding: "9px 10px" }}>
                      {/* The API sends `metrics` as a plain object; a Map is accepted too. */}
                      {importedEntries(row).filter(([metric]) => IMPORTED_METRICS.includes(metric)).slice(0, 3).map(([metric, list]) => (
                        <span key={metric} data-testid="kpi-imported" style={{ display: "inline-block", marginRight: "6px", marginBottom: "2px", padding: "1px 6px", borderRadius: "999px", border: "1px solid rgba(245,158,11,0.4)", color: "#fbbf24", fontSize: "9px" }}>
                          {metric} {formatCompact(list[0].value)}
                        </span>
                      ))}
                      {importedEntries(row).length === 0 && <span style={{ color: "var(--text-muted)" }}>--</span>}
                    </td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Boost candidates: the strongest posts of the month. */}
          <div style={{ marginTop: "22px" }} data-testid="kpi-boost">
            <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "10px" }}>
              <Sparkles size={14} color="#fbbf24" />
              <p style={{ fontSize: "12px", fontWeight: "800", color: "#fff" }}>Boost candidates</p>
              <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>{monthLabel(activeMonth)}</span>
            </div>
            {boostPosts.length === 0 ? (
              <p style={{ fontSize: "11px", color: "var(--text-muted)" }}>No posts captured this month yet.</p>
            ) : (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 260px), 1fr))", gap: "10px" }}>
                {boostPosts.map((post) => (
                  <div key={`${post.platform}-${post.postId}`} style={{ padding: "12px 14px", borderRadius: "10px", background: "rgba(255,255,255,0.02)", border: "1px solid var(--border-subtle)", minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                      <span style={{ fontSize: "9px", fontWeight: "800", padding: "2px 7px", borderRadius: "999px", background: "rgba(168,85,247,0.14)", color: "#e9d5ff", border: "1px solid rgba(168,85,247,0.30)" }}>{post.platform}</span>
                      {post.url && (
                        <a
                          href={post.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-label={`Open post on ${post.row?.platformLabel || post.platform}`}
                          data-testid="kpi-boost-open"
                          className="tr-btn tr-btn-ghost tr-btn-sm kpi-boost-open"
                        >
                          <ExternalLink size={12} aria-hidden="true" />
                          <span>Open post</span>
                        </a>
                      )}
                    </div>
                    <p title={post.caption || ""} style={{ marginTop: "7px", fontSize: "12px", fontWeight: "600", color: "#fff", lineHeight: 1.4, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
                      {post.caption || "Untitled post"}
                    </p>
                    <div style={{ display: "flex", gap: "12px", flexWrap: "wrap", marginTop: "8px", fontSize: "10px", color: "var(--text-secondary)" }}>
                      <span><strong style={{ color: "#fff" }}>{post.views === null || post.views === undefined ? "--" : formatCompact(post.views)}</strong> views</span>
                      <span><strong style={{ color: "#fff" }}>{post.interactions === null || post.interactions === undefined ? "--" : formatCompact(post.interactions)}</strong> interactions</span>
                      <span><strong style={{ color: "#fff" }}>{post.perView === null || post.perView === undefined ? "--" : formatRate(post.perView, 2)}</strong> /view</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <p style={{ marginTop: "14px", fontSize: "10px", color: "var(--text-muted)" }}>
            Rank/cadence maths is shared with the talent board. Metrics list: {LEADERBOARD_METRICS.length} leaderboard keys, {IMPORTED_METRICS.length} importable metrics.
          </p>
        </>
      )}

      {importOpen && (
        <KpiImportDialog
          accounts={accounts}
          onClose={() => setImportOpen(false)}
          onImported={() => { setImportOpen(false); load(); }}
        />
      )}
    </div>
  );
}

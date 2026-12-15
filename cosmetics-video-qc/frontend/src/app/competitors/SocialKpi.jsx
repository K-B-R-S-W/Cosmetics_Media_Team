"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, BarChart3, ChevronsUpDown, ExternalLink, RefreshCw, Sparkles, TrendingDown, TrendingUp, Upload } from "lucide-react";

import { LEADERBOARD_METRICS, formatCompact, formatRate } from "@/lib/leaderboard";
import { IMPORTED_METRICS, kpiColumnValues, mergeMonthOptions, monthLabel } from "@/lib/socialKpi";
import { COMPARE_SORT_OPTIONS, compareBarsByPlatform, compareHeaderState, comparePlatforms, rankCompareRows } from "@/lib/socialKpiCompare";
import ForecastBars from "../components/ForecastBars";
import Sparkline from "../components/Sparkline";
import KpiImportDialog from "./KpiImportDialog";
import SocialReportButton from "../components/SocialReportDialog";
import "./socialKpi.css";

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


/** "-340 (-0.4%)" style label for a drop/gain, signed. */
function signedLabel(change, percent) {
  if (change === null || change === undefined) return "--";
  const sign = change > 0 ? "+" : "";
  const pct = percent === null || percent === undefined ? "" : ` (${percent > 0 ? "+" : ""}${formatRate(percent, 1)})`;
  return `${sign}${formatCompact(change)}${pct}`;
}

/** YouTube subscriber-drop badge: down / up / flat chip from the detector result. */
function DropBadge({ drop }) {
  if (!drop || drop.change === null || drop.change === undefined) return null;
  if (drop.dropped) {
    return (
      <span
        className={`skpi-chip ${drop.severity === "significant" ? "skpi-chip-down" : "skpi-chip-warn"}`}
        data-testid="kpi-drop-badge"
        data-severity={drop.severity}
        title="Latest subscriber count is below the previous reading (net change, public count)"
      >
        <TrendingDown size={11} aria-hidden="true" /> {signedLabel(drop.change, drop.percent)}
      </span>
    );
  }
  return (
    <span className={`skpi-chip ${drop.change > 0 ? "skpi-chip-up" : "skpi-chip-flat"}`} data-testid="kpi-growth-badge">
      <TrendingUp size={11} aria-hidden="true" /> {drop.change === 0 ? "No change" : signedLabel(drop.change, drop.percent)}
    </span>
  );
}

function ChangeCell({ row, testId }) {
  const tone = row.change === null ? "skpi-muted" : row.change >= 0 ? "skpi-up" : "skpi-down";
  return (
    <td data-testid={testId} className={`skpi-num ${tone}`}>
      {row.change === null ? "--" : `${row.change > 0 ? "+" : ""}${formatCompact(row.change)}`}
      {testId !== "compare-change" && row.changePercent !== null && row.changePercent !== undefined ? ` (${formatRate(row.changePercent, 1)})` : ""}
      {row.drop?.dropped && (
        <span className="skpi-micro skpi-down">subscribers fell on last reading</span>
      )}
    </td>
  );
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

  if (ownAccounts === 0) {
    return (
      <div data-testid="compare-no-own" className="skpi-state">
        <p className="skpi-state-title">Add our brands in Settings &gt; Our brands.</p>
        <p className="skpi-state-body">The compare view needs at least one of our brands to highlight.</p>
      </div>
    );
  }
  if (!(rows || []).length) {
    return (
      <div data-testid="compare-empty" className="skpi-state">
        <p className="skpi-state-title">No social KPIs to compare for this month.</p>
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
      <div className="skpi-toolbar" style={{ marginBottom: "14px" }}>
        <label className="skpi-field">
          Platform
          <select
            aria-label="Compare platform filter"
            data-testid="compare-platform"
            value={platform}
            onChange={(event) => onPlatform(event.target.value)}
          >
            <option value="all">All platforms</option>
            {platforms.map((key) => (
              <option key={key} value={key}>{key.charAt(0).toUpperCase() + key.slice(1)}</option>
            ))}
          </select>
        </label>
        <span className="skpi-note" data-testid="compare-count">{visible.length} visible</span>
      </div>

      <div className="skpi-compare-bars" data-testid="compare-charts">
        {bars.map((group) => (
          <div key={group.platform} className="skpi-card" data-testid={`compare-chart-${group.platform}`}>
            <p className="skpi-card-title" style={{ marginBottom: "10px" }}>
              {group.label} · {group.metric === "subscribers" ? "subscribers" : "followers"}
            </p>
            <div style={{ display: "flex", flexDirection: "column", gap: "7px" }}>
              {group.bars.map((bar) => (
                <div key={bar.account} className="skpi-bar-row">
                  <span title={bar.account} style={{ color: bar.isOwn ? "var(--accent-rose)" : "var(--text-secondary)", fontWeight: bar.isOwn ? 800 : 500, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {bar.account}
                  </span>
                  <span className="skpi-bar-track">
                    <span
                      data-testid={bar.isOwn ? "compare-bar-own" : "compare-bar"}
                      data-account={bar.account}
                      className={`skpi-bar-fill${bar.isOwn ? " is-own" : ""}`}
                      style={{ width: `${bar.percent}%` }}
                    />
                  </span>
                  <span className="skpi-strong">{formatCompact(bar.value)}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>

      <div className="skpi-table-wrap" data-testid="compare-table-scroll">
        <table className="skpi-table" style={{ minWidth: "820px" }} data-testid="compare-table">
          <thead>
            <tr>
              {header("rank", "Rank")}
              {header("account", "Account")}
              {header("platform", "Platform")}
              <th scope="col" className="kpi-plain-th">Refreshed</th>
              {header("followers", "Followers")}
              {header("subscribers", "Subscribers")}
              {header("change", "Change")}
              {header("cadence", "Posts/week vs target")}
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
                  className={`${row.isOwn ? "is-own" : ""}${row.drop?.dropped ? " is-dropping" : ""}`}
                >
                  <td className="skpi-strong">{row.rank ?? "–"}</td>
                  <td className="skpi-strong" style={{ color: row.isOwn ? "var(--accent-rose)" : "#fff", fontWeight: row.isOwn ? 800 : 600 }}>
                    {row.account}{row.isOwn ? " (us)" : ""}
                    {row.referenceOnly && (
                      <span className="skpi-chip" data-testid="reference-only-tag" title="Shown for reference. Not counted in ranks or averages." style={{ marginLeft: 6, fontSize: 11, color: "#fbbf24", borderColor: "rgba(251,191,36,0.45)" }}>
                        Reference only
                      </span>
                    )}
                  </td>
                  <td><span className="skpi-chip skpi-chip-platform">{row.platformLabel}</span></td>
                  <td data-testid="compare-refreshed" style={{ whiteSpace: "nowrap" }} className={row.hasSnapshotThisMonth === false ? "skpi-micro is-warn" : "skpi-muted"}>
                    {row.lastSnapshotAt ? formatRefreshDate(row.lastSnapshotAt) : "never"}
                    {row.hasSnapshotThisMonth === false && (
                      <span className="skpi-micro is-warn">no snapshot this month</span>
                    )}
                  </td>
                  <td data-testid="compare-followers" className={`skpi-num ${values.followers === null ? "skpi-muted" : "skpi-strong"}`} style={{ whiteSpace: "nowrap" }}>
                    {values.followers === null ? "--" : formatCompact(values.followers)}
                  </td>
                  <td data-testid="compare-subscribers" className={`skpi-num ${values.subscribers === null ? "skpi-muted" : "skpi-strong"}`} style={{ whiteSpace: "nowrap" }}>
                    {values.subscribers === null ? "--" : formatCompact(values.subscribers)}
                  </td>
                  <ChangeCell row={row} testId="compare-change" />
                  <td data-testid="compare-cadence">
                    {row.postsTracked === false ? (
                      <span className="skpi-muted" title="No posts are scraped for this platform, so a post count would be a false zero">
                        --
                        <span className="skpi-micro">posts not tracked</span>
                      </span>
                    ) : (
                      <>
                        {row.cadence?.perWeek ?? 0} / {row.cadence?.targetPerWeek ?? 0}
                        <span className={`skpi-micro${row.cadence?.onTarget ? " skpi-up" : ""}`}>
                          {row.cadence?.posts ?? 0} posts
                        </span>
                      </>
                    )}
                  </td>
                  <td className="skpi-num">{formatRate(row.engagement, 2)}</td>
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
  const droppingRows = rows.filter((row) => row.drop?.dropped);
  const youtubeTracked = rows.filter((row) => row.drop).length;
  const boostPosts = rows
    .flatMap((row) => (row.boostCandidates || []).map((post) => ({ ...post, row })))
    .sort((a, b) => (b.interactions ?? -1) - (a.interactions ?? -1))
    .slice(0, 5);
  const hasImported = rows.some((row) => importedEntries(row).length > 0);
  const summaryTiles = [
    { label: "Total followers", value: formatCompact(followerSum), sub: `${rows.length} account${rows.length === 1 ? "" : "s"} tracked` },
    { label: "Net change", value: `${changeSum >= 0 ? "+" : ""}${formatCompact(changeSum)}`, sub: "vs previous month", tone: changeSum >= 0 ? "skpi-up" : "skpi-down" },
    { label: "Target achievement", value: achieved === null ? "--" : `${Math.round(achieved * 100)}%`, sub: targetSum > 0 ? `${formatCompact(followerSum)} of ${formatCompact(targetSum)}` : "No target set" },
    { label: "Posts this month", value: String(postsSum), sub: plannedSum > 0 ? `target ${plannedSum}` : "no cadence target" },
  ];
  if (youtubeTracked > 0) {
    summaryTiles.push({
      label: "YouTube subscriber drops",
      value: String(droppingRows.length),
      sub: droppingRows.length ? "channel(s) fell on last reading" : `${youtubeTracked} channel${youtubeTracked === 1 ? "" : "s"}, none falling`,
      tone: droppingRows.length ? "skpi-down" : "skpi-up",
      alert: droppingRows.length > 0,
      testId: "kpi-tile-drops",
    });
  }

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
    <div data-testid="social-kpi" className="skpi">
      <div className="skpi-head">
        <div className="skpi-title">
          <span className="skpi-title-icon"><BarChart3 size={17} color="#f472b6" aria-hidden="true" /></span>
          <div>
            <h3>Social KPI</h3>
            <small>{monthLabel(activeMonth)}</small>
          </div>
        </div>
        <div className="skpi-toolbar">
          <div role="group" aria-label="Social KPI view" className="skpi-seg">
            <button type="button" data-testid="kpi-view-own" aria-pressed={view === "own"} onClick={() => setView("own")}>
              Our brands
            </button>
            <button type="button" data-testid="kpi-view-compare" aria-pressed={view === "compare"} onClick={() => setView("compare")}>
              Compare with competitors
            </button>
          </div>
          <label className="skpi-field">
            Month
            <select value={activeMonth || ""} onChange={(event) => setMonth(event.target.value)} data-testid="kpi-month">
              {(monthOptions.length ? monthOptions : [activeMonth]).filter(Boolean).map((key) => (
                <option key={key} value={key}>{monthLabel(key)}</option>
              ))}
            </select>
          </label>
          <label className="skpi-field">
            Target/week
            <input type="number" min="1" max="14" value={targetWeek} onChange={(event) => setTargetWeek(Number(event.target.value) || 5)} data-testid="kpi-cadence-target" />
          </label>
          <button type="button" onClick={openImport} data-testid="kpi-import-open" className="skpi-btn skpi-btn-primary">
            <Upload size={12} aria-hidden="true" /> Import CSV
          </button>
          <SocialReportButton variant="kpi" />
          <button type="button" onClick={load} disabled={loading} aria-label="Reload the KPIs" className="skpi-btn">
            <RefreshCw size={12} aria-hidden="true" />
          </button>
        </div>
      </div>

      <p className="skpi-note">
        Scraped (public) from the last profile snapshot of the month · Imported (CSV) from your export · no account login is used anywhere.
        {youtubeTracked > 0 ? " YouTube subscribers are read daily from the YouTube Data API; counts are net and rounded by YouTube." : ""}
      </p>

      {loading && !error && rows.length === 0 && (
        <div data-testid="kpi-loading" aria-busy="true" className="skpi-tiles">
          <div className="skpi-skeleton" /><div className="skpi-skeleton" /><div className="skpi-skeleton" /><div className="skpi-skeleton" />
        </div>
      )}

      {!error && view === "own" && droppingRows.length > 0 && (
        <div className="skpi-alert" role="alert" data-testid="kpi-drop-alert">
          <span className="skpi-alert-icon"><AlertTriangle size={16} aria-hidden="true" /></span>
          <div>
            <h4>YouTube subscribers dropped on the last reading</h4>
            <ul>
              {droppingRows.map((row) => (
                <li key={`${row.account}-drop`} data-testid="kpi-drop-item">
                  <strong>{row.account}</strong>: {signedLabel(row.drop.change, row.drop.percent)} to {formatCompact(row.drop.latest?.value)}
                  {row.drop.weekChange !== null && row.drop.weekChange !== undefined ? ` · ${signedLabel(row.drop.weekChange, row.drop.weekPercent)} over 7 days` : ""}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {!error && view === "own" && rows.length > 0 && (
        <div data-testid="kpi-summary" className="skpi-tiles">
          {summaryTiles.map((tile) => (
            <div key={tile.label} className={`skpi-tile${tile.alert ? " is-alert" : ""}`} data-testid={tile.testId}>
              <p className="skpi-tile-label">{tile.label}</p>
              <p className={`skpi-tile-value ${tile.tone || ""}`}>{tile.value}</p>
              <p className="skpi-tile-sub">{tile.sub}</p>
            </div>
          ))}
        </div>
      )}

      {error ? (
        <div data-testid="kpi-error-state" className="skpi-state is-error">
          <p className="skpi-state-title" style={{ color: "#fca5a5" }}>Social KPI could not load</p>
          <p className="skpi-state-body" data-testid="kpi-error-message">{error}</p>
          <button type="button" onClick={load} className="skpi-btn skpi-btn-primary" style={{ marginTop: "12px" }}>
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
        !loading && (
          <div data-testid="kpi-empty" className="skpi-state">
            <p className="skpi-state-title">
              {data.ownAccounts === 0 ? "Add our brands in Settings > Our brands." : `No social KPIs for ${monthLabel(activeMonth)}`}
            </p>
            <p className="skpi-state-body">
              {data.ownAccounts === 0 ? "The Social KPI view only lists our own brands." : "Run a scan, or import an export with the button above."}
            </p>
          </div>
        )
      ) : (
        <>
          {/* Deck-style Forecast vs Actual, one chart per account/platform. */}
          {charts.length > 0 && (
            <div data-testid="kpi-charts" className="skpi-cards">
              {charts.map(({ row, entries }) => (
                <div key={`${row.account}-${row.platform}-chart`} className="skpi-card" data-testid="kpi-chart">
                  <div className="skpi-card-head">
                    <div style={{ minWidth: 0 }}>
                      <p className="skpi-card-title">{row.account}</p>
                      <p className="skpi-card-sub">
                        {row.metric === "subscribers" ? "Subscribers" : "Followers"} · forecast vs actual
                      </p>
                    </div>
                    <span className="skpi-chip skpi-chip-platform">{row.platformLabel}</span>
                  </div>
                  <ForecastBars entries={entries} label={row.metric} account={row.account} platformLabel={row.platformLabel} />
                </div>
              ))}
            </div>
          )}

          <div className="skpi-table-wrap">
            <table className="skpi-table" data-testid="kpi-table">
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Platform</th>
                  <th>Month-end</th>
                  <th>Change</th>
                  <th>Target</th>
                  <th>Cadence</th>
                  <th>Subscriber trend</th>
                  {hasImported && <th>Imported (CSV)</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={`${row.account}-${row.platform}`} data-testid="kpi-row" className={`${row.isOwn ? "is-own" : ""}${row.drop?.dropped ? " is-dropping" : ""}`}>
                    <td className="skpi-strong">{row.account}</td>
                    <td>
                      <span className="skpi-chip skpi-chip-platform">{row.platformLabel}</span>
                      <span data-testid="kpi-last-refreshed" className={`skpi-micro${row.hasSnapshotThisMonth === false ? " is-warn" : ""}`}>
                        Last refreshed: {row.lastSnapshotAt ? formatRefreshDate(row.lastSnapshotAt) : "never"}
                      </span>
                      {row.hasSnapshotThisMonth === false && (
                        <span data-testid="kpi-stale-hint" className="skpi-micro is-warn">
                          No snapshot this month
                        </span>
                      )}
                    </td>
                    <td>
                      <span className="skpi-strong skpi-num" data-testid="kpi-month-end">{formatCompact(row.monthEndValue)}</span>
                      <span className="skpi-micro">Scraped (public) · {row.metric}</span>
                    </td>
                    <ChangeCell row={row} testId="kpi-change" />
                    <td>
                      {editing === `${row.account}-${row.platform}` ? (
                        <span className="skpi-target-edit">
                          <input value={draft} onChange={(event) => setDraft(event.target.value)} aria-label="Target value" data-testid="kpi-target-input" />
                          <button type="button" disabled={saving} onClick={() => saveTarget(row)} data-testid="kpi-target-save">Save</button>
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
                          className={`skpi-target-btn${row.target?.target ? " has-value" : ""}`}
                        >
                          {row.target?.target === null || row.target?.target === undefined ? "Add target" : `${formatCompact(row.target.target)} · ${row.target.achieved === null ? "--" : `${Math.round(row.target.achieved * 100)}%`}`}
                        </button>
                      )}
                    </td>
                    <td>
                      {row.cadence.perWeek}/week
                      <span className={`skpi-micro ${row.cadence.onTarget ? "skpi-up" : "skpi-down"}`}>
                        target {row.cadence.minimumPerWeek}-{row.cadence.targetPerWeek} · {row.cadence.posts} post{row.cadence.posts === 1 ? "" : "s"}
                      </span>
                    </td>
                    <td>
                      {row.drop ? (
                        <>
                          <span className="skpi-trend" data-testid="kpi-yt-trend" style={{ marginTop: 0 }}>
                            <Sparkline
                              points={row.drop.spark}
                              width={84}
                              height={24}
                              color={row.drop.dropped ? "#fb7185" : "#34d399"}
                              label={`${row.account} daily subscribers`}
                            />
                            <DropBadge drop={row.drop} />
                          </span>
                          {row.drop.stale && row.drop.readings > 0 && (
                            <span className="skpi-micro is-warn" data-testid="kpi-yt-stale">Daily reading is older than 3 days</span>
                          )}
                        </>
                      ) : (
                        <span className="skpi-muted">--</span>
                      )}
                    </td>
                    {hasImported && <td>
                      {/* The API sends `metrics` as a plain object; a Map is accepted too. */}
                      {importedEntries(row).filter(([metric]) => IMPORTED_METRICS.includes(metric)).slice(0, 3).map(([metric, list]) => (
                        <span key={metric} data-testid="kpi-imported" className="skpi-imported">
                          {metric} {formatCompact(list[0].value)}
                        </span>
                      ))}
                      {importedEntries(row).length === 0 && <span className="skpi-muted">--</span>}
                    </td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Boost candidates: the strongest posts of the month. */}
          <div data-testid="kpi-boost">
            <div className="skpi-section-title">
              <Sparkles size={14} color="#fbbf24" aria-hidden="true" />
              <span>Boost candidates</span>
              <span className="skpi-note">{monthLabel(activeMonth)}</span>
            </div>
            {boostPosts.length === 0 ? (
              <p className="skpi-note">No posts captured this month yet.</p>
            ) : (
              <div className="skpi-boost-grid">
                {boostPosts.map((post) => (
                  <div key={`${post.platform}-${post.postId}`} className="skpi-boost">
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                      <span className="skpi-chip skpi-chip-platform">{post.platform}</span>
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
                    <p title={post.caption || ""} className="skpi-boost-caption">
                      {post.caption || "Untitled post"}
                    </p>
                    <div className="skpi-boost-stats">
                      <span><strong>{post.views === null || post.views === undefined ? "--" : formatCompact(post.views)}</strong> views</span>
                      <span><strong>{post.interactions === null || post.interactions === undefined ? "--" : formatCompact(post.interactions)}</strong> interactions</span>
                      <span><strong>{post.perView === null || post.perView === undefined ? "--" : formatRate(post.perView, 2)}</strong> /view</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
          <p className="skpi-note">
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

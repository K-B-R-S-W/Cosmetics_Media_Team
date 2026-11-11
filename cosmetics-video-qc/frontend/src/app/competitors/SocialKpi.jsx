"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { BarChart3, RefreshCw, Upload } from "lucide-react";

import { LEADERBOARD_METRICS, formatCompact, formatRate } from "@/lib/leaderboard";
import { IMPORTED_METRICS, monthLabel } from "@/lib/socialKpi";
import { COMPARE_SORT_OPTIONS, compareBarsByPlatform, comparePlatforms, rankCompareRows } from "@/lib/socialKpiCompare";
import { adminKeyErrorMessage, withAdminKey } from "@/lib/adminKey";
import ForecastBars from "../components/ForecastBars";
import AdminKeyField from "./AdminKeyField";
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

  const header = (key, label) => (
    <th key={key} scope="col" style={{ padding: "6px 8px", whiteSpace: "nowrap" }}>
      {key === "rank" ? label : (
        <button
          type="button"
          onClick={() => onSort(key)}
          data-testid={`compare-sort-${key}`}
          aria-label={`Sort by ${label}${sortKey === key ? (sortDir === "desc" ? " descending" : " ascending") : ""}`}
          style={{
            background: "transparent", border: 0, padding: 0, cursor: "pointer",
            color: sortKey === key ? "#fff" : "var(--text-muted)", fontSize: "11px", fontWeight: "700",
            textDecoration: sortKey === key ? "underline" : "none",
          }}
        >
          {label}
        </button>
      )}
    </th>
  );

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
            <p style={{ fontSize: "12px", fontWeight: "700", color: "#fff", marginBottom: "8px" }}>{group.label} · followers</p>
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

      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "11px" }} data-testid="compare-table">
          <thead>
            <tr style={{ color: "var(--text-muted)", textAlign: "left" }}>
              {header("rank", "Rank")}
              {header("account", "Account")}
              {header("platform", "Platform")}
              {header("followers", "Followers")}
              {header("change", "Change")}
              {header("cadence", "Posts/week vs target")}
              {header("format", "Format mix")}
              {header("engagement", "Engagement")}
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => (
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
                <td style={{ padding: "7px 8px" }}>{row.platformLabel}</td>
                <td style={{ padding: "7px 8px", color: "#fff", fontWeight: "700" }}>{formatCompact(row.monthEndValue)}</td>
                <td style={{ padding: "7px 8px", color: row.change === null ? "var(--text-muted)" : row.change >= 0 ? "#34d399" : "#fca5a5" }}>
                  {row.change === null ? "--" : `${row.change > 0 ? "+" : ""}${formatCompact(row.change)}`}
                </td>
                <td style={{ padding: "7px 8px" }} data-testid="compare-cadence">
                  {row.cadence?.perWeek ?? 0} / {row.cadence?.targetPerWeek ?? 0}
                  <span style={{ display: "block", fontSize: "9px", color: row.cadence?.onTarget ? "#34d399" : "var(--text-muted)" }}>
                    {row.cadence?.posts ?? 0} posts
                  </span>
                </td>
                <td style={{ padding: "7px 8px" }}>{row.mixLabel}</td>
                <td style={{ padding: "7px 8px" }}>{formatRate(row.engagement, 2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function SocialKpi({ accounts = [] }) {
  const [data, setData] = useState({ rows: [], months: [], month: null, targetPerWeek: 5 });
  const [month, setMonth] = useState(null);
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
  // P17: React state only. Never localStorage, cookies or the URL.
  const [adminKey, setAdminKey] = useState("");
  const [keyHint, setKeyHint] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const query = new URLSearchParams();
      if (month) query.set("month", month);
      query.set("targetPerWeek", String(targetWeek));
      const response = await fetch(`/api/competitors/kpi?${query.toString()}`);
      const json = await response.json();
      if (!response.ok) throw new Error(json.error || "Could not load the KPIs");
      setData(json);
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
    if (!adminKey) {
      setKeyHint("Enter the admin key to edit targets.");
      return;
    }
    setSaving(true);
    try {
      const response = await fetch("/api/competitors/kpi/targets", {
        method: "POST",
        headers: withAdminKey({ "Content-Type": "application/json" }, adminKey),
        body: JSON.stringify({ account: row.account, platform: row.platform, metric: row.metric, month: activeMonth, target: draft }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(adminKeyErrorMessage(response.status, json));
      setEditing(null);
      setDraft("");
      setKeyHint(null);
      await load();
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setSaving(false);
    }
  };

  const openImport = () => {
    if (!adminKey) {
      setKeyHint("Enter the admin key to import CSVs.");
      return;
    }
    setKeyHint(null);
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
              {(months.length ? months : [activeMonth]).filter(Boolean).map((key) => (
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

      <div style={{ marginBottom: "10px" }}>
        <AdminKeyField
          unlocked={Boolean(adminKey)}
          onUnlock={(key) => { setAdminKey(key); setKeyHint(null); setError(null); }}
          onLock={() => { setAdminKey(""); setKeyHint(null); }}
        />
      </div>

      <p style={{ fontSize: "10px", color: "var(--text-muted)", marginBottom: "14px" }}>
        Scraped (public) from the last profile snapshot of the month · Imported (CSV) from your export · no account login is used anywhere.
      </p>

      {keyHint && (
        <p data-testid="kpi-key-hint" style={{ fontSize: "11px", color: "#fbbf24", marginBottom: "10px" }}>{keyHint}</p>
      )}

      {error && <p data-testid="kpi-error" style={{ fontSize: "11px", color: "#fca5a5", marginBottom: "12px" }}>{error}</p>}

      {view === "compare" ? (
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
                <div key={`${row.account}-${row.platform}-chart`} className="glass-panel" style={{ padding: "14px" }} data-testid="kpi-chart">
                  <p style={{ fontSize: "12px", fontWeight: "700", color: "#fff" }}>
                    {row.account} · {row.platformLabel}
                    <span style={{ fontSize: "10px", color: "var(--text-muted)", fontWeight: "500", marginLeft: "6px" }}>
                      {row.metric === "subscribers" ? "Subscribers" : "Followers"} · Forecast vs Actual
                    </span>
                  </p>
                  <ForecastBars entries={entries} label={row.metric} />
                </div>
              ))}
            </div>
          )}

          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "11px" }} data-testid="kpi-table">
              <thead>
                <tr style={{ color: "var(--text-muted)", textAlign: "left" }}>
                  <th style={{ padding: "6px 8px" }}>Account</th>
                  <th style={{ padding: "6px 8px" }}>Platform</th>
                  <th style={{ padding: "6px 8px" }}>Month-end</th>
                  <th style={{ padding: "6px 8px" }}>Change</th>
                  <th style={{ padding: "6px 8px" }}>Target</th>
                  <th style={{ padding: "6px 8px" }}>Cadence</th>
                  <th style={{ padding: "6px 8px" }}>Format mix</th>
                  <th style={{ padding: "6px 8px" }}>Imported (CSV)</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={`${row.account}-${row.platform}`} data-testid="kpi-row" style={{ borderTop: "1px solid var(--border-subtle)", color: "var(--text-secondary)", background: row.isOwn ? "rgba(244,63,94,0.05)" : "transparent" }}>
                    <td style={{ padding: "7px 8px", color: "#fff", fontWeight: "700" }}>{row.account}{row.isOwn ? " (us)" : ""}</td>
                    <td style={{ padding: "7px 8px" }}>{row.platformLabel}</td>
                    <td style={{ padding: "7px 8px" }}>
                      <span style={{ color: "#fff", fontWeight: "700" }} data-testid="kpi-month-end">{formatCompact(row.monthEndValue)}</span>
                      <span style={{ display: "block", fontSize: "9px", color: "var(--text-muted)" }}>Scraped (public) · {row.metric}</span>
                    </td>
                    <td style={{ padding: "7px 8px", color: row.change === null ? "var(--text-muted)" : row.change >= 0 ? "#34d399" : "#fca5a5" }}>
                      {row.change === null ? "--" : `${row.change > 0 ? "+" : ""}${formatCompact(row.change)}`}
                      {row.changePercent !== null && row.changePercent !== undefined ? ` (${formatRate(row.changePercent, 1)})` : ""}
                    </td>
                    <td style={{ padding: "7px 8px" }}>
                      {editing === `${row.account}-${row.platform}` ? (
                        <span style={{ display: "inline-flex", gap: "4px" }}>
                          <input value={draft} onChange={(event) => setDraft(event.target.value)} aria-label="Target value" data-testid="kpi-target-input" style={{ width: "80px", background: "rgba(255,255,255,0.06)", color: "#fff", border: "1px solid var(--border-subtle)", borderRadius: "5px", padding: "2px 5px", fontSize: "11px" }} />
                          <button type="button" disabled={saving} onClick={() => saveTarget(row)} data-testid="kpi-target-save" style={{ fontSize: "10px", padding: "2px 6px", borderRadius: "5px", background: "rgba(52,211,153,0.16)", border: "1px solid rgba(52,211,153,0.4)", color: "#6ee7b7", cursor: "pointer" }}>Save</button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            if (!adminKey) {
                              setKeyHint("Enter the admin key to edit targets.");
                              return;
                            }
                            setKeyHint(null);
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
                    <td style={{ padding: "7px 8px" }}>
                      {row.cadence.perWeek}/week
                      <span style={{ display: "block", fontSize: "9px", color: row.cadence.onTarget ? "#34d399" : "#fca5a5" }}>
                        target {row.cadence.minimumPerWeek}-{row.cadence.targetPerWeek} · {row.cadence.posts} post{row.cadence.posts === 1 ? "" : "s"}
                      </span>
                    </td>
                    <td style={{ padding: "7px 8px", whiteSpace: "nowrap" }}>
                      reel {row.cadence.mix.reel} · carousel {row.cadence.mix.carousel} · photo {row.cadence.mix.photo}
                    </td>
                    <td style={{ padding: "7px 8px" }}>
                      {/* The API sends `metrics` as a plain object; a Map is accepted too. */}
                      {importedEntries(row).filter(([metric]) => IMPORTED_METRICS.includes(metric)).slice(0, 3).map(([metric, list]) => (
                        <span key={metric} data-testid="kpi-imported" style={{ display: "inline-block", marginRight: "6px", marginBottom: "2px", padding: "1px 6px", borderRadius: "999px", border: "1px solid rgba(245,158,11,0.4)", color: "#fbbf24", fontSize: "9px" }}>
                          {metric} {formatCompact(list[0].value)}
                        </span>
                      ))}
                      {importedEntries(row).length === 0 && <span style={{ color: "var(--text-muted)" }}>--</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Boost candidates: the strongest posts of the month. */}
          <div style={{ marginTop: "22px" }} data-testid="kpi-boost">
            <p style={{ fontSize: "12px", fontWeight: "800", color: "#fff", marginBottom: "8px" }}>Boost candidates · {monthLabel(activeMonth)}</p>
            {rows.flatMap((row) => row.boostCandidates.map((post) => ({ ...post, row }))).length === 0 ? (
              <p style={{ fontSize: "11px", color: "var(--text-muted)" }}>No posts captured this month yet.</p>
            ) : (
              <ol style={{ margin: "0 0 0 16px", padding: 0, fontSize: "11px", color: "var(--text-secondary)" }}>
                {rows
                  .flatMap((row) => row.boostCandidates.map((post) => ({ ...post, row })))
                  .sort((a, b) => (b.interactions ?? -1) - (a.interactions ?? -1))
                  .slice(0, 5)
                  .map((post) => (
                    <li key={`${post.platform}-${post.postId}`} style={{ marginBottom: "4px" }}>
                      <span style={{ color: "#fff", fontWeight: "700" }}>{post.account}</span> · {post.platform} ·{" "}
                      {formatCompact(post.interactions)} interactions
                      {post.views !== null ? ` · ${formatRate(post.perView, 2)}/view` : ""}
                      {post.url ? <> · <a href={post.url} target="_blank" rel="noreferrer" style={{ color: "#fda4af" }}>open</a></> : null}
                    </li>
                ))}
              </ol>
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
          adminKey={adminKey}
          onClose={() => setImportOpen(false)}
          onImported={() => { setImportOpen(false); load(); }}
        />
      )}
    </div>
  );
}

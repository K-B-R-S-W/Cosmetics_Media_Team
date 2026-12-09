"use client";

import { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";

import { comparableWindow, formatDelta, formatGrowthCount, formatPercent, snapshotAtCheckpoint } from "@/lib/postGrowth";
import { formatCompact } from "@/lib/leaderboard";

/**
 * P13 — the full growth dialog for one post: a line chart plus the snapshot table.
 *
 * Every reading comes from `/api/competitors/posts/[postId]/history`; nothing is computed
 * for a metric the platform did not report (a null cell stays "--").
 */
function LineChart({ snapshots, metric, forecastBand = null, width = 560, height = 180 }) {
  const points = snapshots
    .map((snapshot, index) => ({ snapshot, index, value: snapshot[metric] === null || snapshot[metric] === undefined ? NaN : Number(snapshot[metric]) }))
    .filter((entry) => Number.isFinite(entry.value));
  const hasBand = Boolean(
    forecastBand
    && metric === "views"
    && Number.isFinite(Number(forecastBand.p25))
    && Number.isFinite(Number(forecastBand.p75)),
  );
  if (points.length < (hasBand ? 1 : 2)) {
    return (
      <p data-testid="growth-chart-empty" style={{ fontSize: "12px", color: "var(--text-muted)", padding: "24px 0" }}>
        Not enough readings yet. Growth appears after the next scan or refresh.
      </p>
    );
  }
  const pad = 28;
  const values = points.map((entry) => entry.value);
  if (hasBand) values.push(Number(forecastBand.p25), Number(forecastBand.p75));
  const min = Math.min(0, ...values);
  const max = Math.max(...values, 1);
  const total = Math.max(1, snapshots.length - 1);
  const x = (index) => (snapshots.length <= 1 ? pad + (width - pad - 8) / 2 : pad + (index / total) * (width - pad - 8));
  const y = (value) => height - pad - ((value - min) / (max - min)) * (height - pad - 12);
  const d = points.map((entry, position) => `${position === 0 ? "M" : "L"}${x(entry.index).toFixed(1)},${y(entry.value).toFixed(1)}`).join(" ");
  const bandTop = hasBand ? y(Number(forecastBand.p75)) : null;
  const bandBottom = hasBand ? y(Number(forecastBand.p25)) : null;
  return (
    <svg width="100%" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${metric} over time`} data-testid="growth-chart">
      {hasBand && (
        <rect
          data-testid="growth-forecast-band"
          x={pad}
          y={bandTop}
          width={width - pad - 8}
          height={Math.max(2, bandBottom - bandTop)}
          fill="rgba(34,211,238,0.14)"
          stroke="rgba(34,211,238,0.35)"
          strokeDasharray="4 3"
        />
      )}
      <line x1={pad} y1={height - pad} x2={width - 8} y2={height - pad} stroke="rgba(148,163,184,0.3)" />
      <line x1={pad} y1={12} x2={pad} y2={height - pad} stroke="rgba(148,163,184,0.3)" />
      <text x={4} y={16} fontSize="9" fill="var(--text-muted)">{formatCompact(max)}</text>
      <text x={4} y={height - pad} fontSize="9" fill="var(--text-muted)">{formatCompact(min)}</text>
      {points.length >= 2 && (
        <path d={d} fill="none" stroke="#22d3ee" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      )}
      {points.map((entry) => (
        <circle key={entry.index} cx={x(entry.index)} cy={y(entry.value)} r="3.5" fill="#22d3ee" />
      ))}
    </svg>
  );
}

export default function GrowthDialog({ postTitle, history, metric = "likes", forecastBand = null, onClose }) {
  const [localMetric, setLocalMetric] = useState(metric);
  useEffect(() => {
    const handleKey = (event) => {
      if (event.key === "Escape") onClose?.();
    };
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [onClose]);
  const snapshots = history?.snapshots || [];
  const chosen = localMetric;
  const chips = useMemo(
    () => ["24h", "72h", "7d", "30d"].map((key) => snapshotAtCheckpoint(snapshots, key, chosen)),
    [snapshots, chosen],
  );
  // P15: compare only readings from the same actor, past any rounded re-baseline.
  const window = comparableWindow(snapshots, chosen);
  const first = window.start;
  const latest = window.latest;
  const from = first ? Number(first[chosen]) : null;
  const to = latest ? Number(latest[chosen]) : null;
  const comparable = first && latest && !window.needsSecond && first[chosen] !== null && latest[chosen] !== null;
  const delta = comparable ? to - from : null;
  const approx = window.approx;
  const rebaselined = window.rebaselinedOn;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Post growth"
      data-testid="growth-dialog"
      onKeyDown={(event) => { if (event.key === "Escape") onClose?.(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose?.(); }}
      style={{
        position: "fixed", inset: 0, zIndex: 1000, display: "grid", placeItems: "center",
        background: "rgba(0, 0, 0, 0.8)",
        backdropFilter: "blur(10px)",
        WebkitBackdropFilter: "blur(10px)",
        padding: "20px",
      }}
    >
      <div
        className="glass-panel"
        data-testid="growth-dialog-panel"
        style={{
          width: "min(680px, 100%)",
          maxHeight: "86vh",
          overflow: "auto",
          padding: "22px",
          backgroundColor: "var(--bg-secondary)",
          border: "1px solid var(--border-subtle)",
          boxShadow: "0 24px 48px -12px rgba(0, 0, 0, 0.7), 0 0 0 1px rgba(255, 255, 255, 0.08)",
        }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px" }}>
          <div>
            <h3 style={{ fontSize: "15px", fontWeight: "800", color: "#fff" }}>{postTitle || "Post growth"}</h3>
            <p style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "3px" }} data-testid="growth-dialog-rows">
              {snapshots.length} reading{snapshots.length === 1 ? "" : "s"}
            </p>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} style={{ background: "transparent", border: "1px solid var(--border-subtle)", borderRadius: "7px", color: "var(--text-secondary)", cursor: "pointer", width: "26px", height: "26px", display: "grid", placeItems: "center" }}>
            <X size={14} />
          </button>
        </div>

        <div style={{ display: "flex", gap: "6px", margin: "14px 0" }}>
          {["views", "likes", "comments", "shares"].map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setLocalMetric(key)}
              aria-pressed={chosen === key}
              style={{
                fontSize: "11px", fontWeight: "700", padding: "5px 10px", borderRadius: "7px", cursor: "pointer",
                textTransform: "capitalize",
                background: chosen === key ? "rgba(34,211,238,0.16)" : "transparent",
                border: `1px solid ${chosen === key ? "rgba(34,211,238,0.45)" : "var(--border-subtle)"}`,
                color: chosen === key ? "#a5f3fc" : "var(--text-muted)",
              }}
            >
              {key}
            </button>
          ))}
        </div>

        {forecastBand && Number.isFinite(Number(forecastBand.p25)) && Number.isFinite(Number(forecastBand.p75)) && (
          <p data-testid="growth-dialog-forecast-band" style={{ fontSize: "11px", color: "#a5f3fc", marginBottom: "8px" }}>
            Forecast band: {Number(forecastBand.p25).toLocaleString()} – {Number(forecastBand.p75).toLocaleString()} views
          </p>
        )}

        <LineChart snapshots={snapshots} metric={chosen} forecastBand={forecastBand} />

        <div style={{ marginTop: "14px", display: "flex", flexWrap: "wrap", gap: "8px", fontSize: "12px" }} data-testid="growth-dialog-summary">
          <span style={{ color: "#fff", fontWeight: "700" }}>
            {formatCompact(comparable ? from : null)} {"->"} {formatCompact(comparable ? to : null)}
          </span>
          <span style={{ color: delta !== null && delta > 0 ? "#34d399" : "var(--text-secondary)" }}>{formatDelta(delta)}</span>
          <span style={{ color: "var(--text-muted)" }}>{formatPercent(comparable && from > 0 ? (to - from) / from : null)}</span>
          {approx && <span data-testid="growth-approx" style={{ color: "#fbbf24", fontSize: "10px" }}>approx.</span>}
          {rebaselined && (
            <span data-testid="growth-rebaselined" style={{ color: "#fbbf24", fontSize: "10px" }}>
              re-baselined on {new Date(rebaselined).toLocaleDateString("en-GB", { timeZone: "Asia/Colombo" })}
            </span>
          )}
          {!comparable && !rebaselined && snapshots.length > 0 && (
            <span style={{ color: "var(--text-muted)", fontSize: "10px" }}>needs a second capture</span>
          )}
        </div>

        <div style={{ display: "flex", gap: "8px", marginTop: "12px", flexWrap: "wrap" }}>
          {chips.map((chip) => (
            <span key={chip.checkpoint} data-testid={`growth-chip-${chip.checkpoint}`} style={{ fontSize: "11px", padding: "4px 8px", borderRadius: "999px", border: "1px solid var(--border-subtle)", color: chip.status === "captured" ? "#a5f3fc" : "var(--text-muted)" }}>
              {chip.checkpoint}: {chip.status === "captured" ? formatCompact(chip.value) : "--"}
            </span>
          ))}
        </div>

        <div style={{ marginTop: "18px", overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "11px" }} data-testid="growth-snapshot-table">
            <thead>
              <tr style={{ color: "var(--text-muted)", textAlign: "left" }}>
                <th style={{ padding: "6px 8px" }}>Captured</th>
                <th style={{ padding: "6px 8px" }}>Source</th>
                {["views", "likes", "comments", "shares", "saves"].map((key) => (
                  <th key={key} style={{ padding: "6px 8px", textTransform: "capitalize" }}>{key}</th>
                ))}
                <th style={{ padding: "6px 8px" }}>Followers</th>
              </tr>
            </thead>
            <tbody>
              {[...snapshots].reverse().map((row) => (
                <tr key={row.id || `${row.captured_at}-${row.source}`} style={{ borderTop: "1px solid var(--border-subtle)", color: "var(--text-secondary)" }}>
                  <td style={{ padding: "6px 8px", whiteSpace: "nowrap" }}>{row.captured_at ? new Date(row.captured_at).toLocaleString("en-GB", { timeZone: "Asia/Colombo" }) : "--"}</td>
                  <td style={{ padding: "6px 8px" }}>{row.source || "--"}</td>
                  {["views", "likes", "comments", "shares", "saves"].map((key) => (
                    <td key={key} style={{ padding: "6px 8px" }}>{row[key] === null || row[key] === undefined ? "--" : formatGrowthCount(row[key])}</td>
                  ))}
                  <td style={{ padding: "6px 8px" }}>{row.followers_at_capture === null || row.followers_at_capture === undefined ? "--" : formatGrowthCount(row.followers_at_capture)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

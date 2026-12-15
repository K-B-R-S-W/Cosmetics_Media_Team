"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { formatCompact } from "@/lib/leaderboard";
import { forecastTooltip } from "@/lib/forecastTooltip";

function isKnown(value) {
  return value !== null && value !== undefined && Number.isFinite(Number(value));
}

function signedExact(value) {
  return `${value > 0 ? "+" : ""}${Number(value).toLocaleString("en-GB")}`;
}

function signedPct(value) {
  const formatted = Number.isInteger(value) ? String(value) : value.toFixed(1);
  return `${value > 0 ? "+" : ""}${formatted}%`;
}

export default function ForecastBars({
  entries = [],
  width = 520,
  height = 150,
  label = "Follows",
  account = "",
  platformLabel = "",
}) {
  const [hovered, setHovered] = useState(null);
  const [pinned, setPinned] = useState(null);
  const rootRef = useRef(null);
  const svgRef = useRef(null);
  const tooltipRef = useRef(null);
  const zoneRefs = useRef([]);

  const active = pinned || hovered;
  const activeEntry = active !== null ? entries[active.index] : null;
  const prevEntry = active !== null && active.index > 0 ? entries[active.index - 1] : null;
  const tooltip = activeEntry ? forecastTooltip(activeEntry, active.series, prevEntry) : null;

  const pad = 26;
  const slot = entries.length ? (width - pad * 2) / entries.length : width;
  const barWidth = Math.min(26, slot / 3);
  const max = Math.max(1, ...entries.flatMap((entry) => [entry.target ?? 0, entry.actual ?? 0]));
  const y = useCallback((value) => height - pad - (value / max) * (height - pad - 14), [height, max]);

  const defaultSeries = (entry) => (isKnown(entry?.actual) ? "actual" : "target");

  const togglePin = (index, series) => {
    setPinned((current) => (current && current.index === index && current.series === series ? null : { index, series }));
  };

  useEffect(() => {
    if (!active) return undefined;
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        setPinned(null);
        setHovered(null);
      }
    };
    const onPointerDown = (event) => {
      if (rootRef.current && !rootRef.current.contains(event.target)) {
        setPinned(null);
        setHovered(null);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [active]);

  const positionTooltip = useCallback(() => {
    const tip = tooltipRef.current;
    const root = rootRef.current;
    const svg = svgRef.current;
    if (!tip || !root || !svg || !active || !activeEntry) return;

    const card = root.closest('[data-testid="kpi-chart"]') || root;
    const rootRect = root.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    const svgRect = svg.getBoundingClientRect();
    const tipRect = tip.getBoundingClientRect();

    const scaleX = svgRect.width / width;
    const scaleY = svgRect.height / height;
    const centerSvg = pad + slot * active.index + slot / 2;
    const anchorX = (svgRect.left - rootRect.left) + centerSvg * scaleX;

    const barValues = [activeEntry.target, activeEntry.actual].filter(isKnown).map(Number);
    const barTopSvg = barValues.length ? Math.min(...barValues.map((value) => y(value))) : height - pad;
    const barTopY = (svgRect.top - rootRect.top) + barTopSvg * scaleY;
    const barBottomY = (svgRect.top - rootRect.top) + (height - pad) * scaleY;

    const margin = 6;
    const minLeft = Math.max(cardRect.left - rootRect.left + margin, -rootRect.left + margin);
    const maxRight = Math.min(cardRect.right - rootRect.left - margin, window.innerWidth - rootRect.left - margin);
    const cardMinTop = Math.max(cardRect.top - rootRect.top + margin, -rootRect.top + margin);
    const maxBottom = Math.min(cardRect.bottom - rootRect.top - margin, window.innerHeight - rootRect.top - margin);

    const tipWidth = tipRect.width;
    const tipHeight = tipRect.height;
    const minTop = rootRect.height >= tipHeight + 4 ? Math.max(2, -rootRect.top + margin) : cardMinTop;

    const left = Math.max(minLeft, Math.min(anchorX - tipWidth / 2, maxRight - tipWidth));
    const arrowLeft = Math.max(12, Math.min(anchorX - left, tipWidth - 12));

    const gap = 8;
    const topAbove = barTopY - tipHeight - gap;
    const topBelow = barBottomY + gap;

    let top;
    let placement;
    if (topAbove >= minTop) {
      top = topAbove;
      placement = "top";
    } else if (topBelow + tipHeight <= maxBottom) {
      top = topBelow;
      placement = "bottom";
    } else {
      top = Math.max(minTop, Math.min(topAbove, maxBottom - tipHeight));
      placement = barTopY - minTop >= maxBottom - barBottomY ? "top" : "bottom";
    }

    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
    tip.style.setProperty("--kpi-arrow-left", `${Math.round(arrowLeft)}px`);
    tip.dataset.placement = placement;
    tip.style.visibility = "visible";
  }, [active, activeEntry, height, slot, width, y]);

  useLayoutEffect(() => {
    positionTooltip();
    if (!active) return undefined;
    window.addEventListener("resize", positionTooltip);
    return () => window.removeEventListener("resize", positionTooltip);
  }, [active, positionTooltip]);

  if (!entries.length) {
    return (
      <p data-testid="forecast-empty" style={{ fontSize: "11px", color: "var(--text-muted)", padding: "16px 0" }}>
        No target or month-end reading yet. Add a target below, or wait for a scan.
      </p>
    );
  }

  const interactiveIndices = entries
    .map((entry, idx) => (isKnown(entry.actual) || isKnown(entry.target) ? idx : -1))
    .filter((idx) => idx >= 0);

  const moveFocus = (currentIndex, delta) => {
    const pos = interactiveIndices.indexOf(currentIndex);
    if (pos === -1) return;
    const nextPos = Math.max(0, Math.min(interactiveIndices.length - 1, pos + delta));
    const nextIndex = interactiveIndices[nextPos];
    if (nextIndex === currentIndex) return;
    const nextSeries = defaultSeries(entries[nextIndex]);
    zoneRefs.current[nextIndex]?.focus();
    if (pinned) setPinned({ index: nextIndex, series: nextSeries });
    else setHovered({ index: nextIndex, series: nextSeries });
  };

  const pillText = [account, platformLabel].filter(Boolean).join(" · ");

  return (
    <div ref={rootRef} className="kpi-forecast-root">
      <div style={{ display: "flex", justifyContent: "flex-end", gap: "14px", alignItems: "center", marginBottom: "2px" }}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: "5px", fontSize: "11px", color: "var(--text-muted)" }}>
          <span style={{ width: "10px", height: "10px", borderRadius: "2px", background: "rgba(148,163,184,0.45)", display: "inline-block" }} />
          Forecast
        </span>
        <span style={{ display: "inline-flex", alignItems: "center", gap: "5px", fontSize: "11px", color: "var(--text-muted)" }}>
          <span style={{ width: "10px", height: "10px", borderRadius: "2px", background: "rgba(var(--accent-rgb),0.85)", display: "inline-block" }} />
          Actual
        </span>
      </div>
      {tooltip && (
        <div
          ref={tooltipRef}
          data-testid="forecast-tooltip"
          data-pinned={pinned ? "true" : "false"}
          role={pinned ? "status" : "tooltip"}
          className="kpi-forecast-tooltip"
          style={{ visibility: "hidden" }}
        >
          <div className="kpi-forecast-tooltip-head">
            <strong className="kpi-forecast-tooltip-month">{tooltip.monthLabel}</strong>
            {pillText && <span className="kpi-forecast-tooltip-pill">{pillText}</span>}
          </div>
          <div className="kpi-forecast-tooltip-rows">
            {tooltip.rows.map((row) => {
              const isSelectedSeries = (row.key === "actual" && active?.series === "actual")
                || (row.key === "target" && active?.series === "target");
              return (
                <div key={row.key} className="kpi-forecast-tooltip-row">
                  <span className="kpi-forecast-tooltip-label">
                    <span
                      className="kpi-forecast-tooltip-dot"
                      style={{ background: row.key === "actual" ? "rgba(var(--accent-rgb),0.85)" : "rgba(148,163,184,0.65)" }}
                    />
                    {row.label}
                  </span>
                  <span
                    className="kpi-forecast-tooltip-val"
                    data-testid={isSelectedSeries ? "forecast-tooltip-value" : undefined}
                  >
                    {row.display}
                  </span>
                </div>
              );
            })}
          </div>
          <div className="kpi-forecast-tooltip-foot">
            {tooltip.hasForecast ? (
              tooltip.achievedPct !== null && tooltip.diff !== null ? (
                <div className="kpi-forecast-tooltip-line" data-testid="forecast-tooltip-diff">
                  <span>{tooltip.achievedPct}% of forecast</span>
                  <span
                    style={{
                      color: tooltip.diff > 0 ? "#34d399" : tooltip.diff < 0 ? "#fca5a5" : "var(--text-secondary)",
                      fontWeight: 700,
                    }}
                  >
                    {tooltip.diff === 0 ? "matches forecast" : `${signedExact(tooltip.diff)} vs forecast`}
                  </span>
                </div>
              ) : (
                <div className="kpi-forecast-tooltip-muted" data-testid="forecast-tooltip-diff">
                  Forecast set · no actual yet
                </div>
              )
            ) : (
              <div className="kpi-forecast-tooltip-muted" data-testid="forecast-tooltip-diff">
                No forecast set. Add a target below the chart.
              </div>
            )}
            {tooltip.prevDiff !== null && (
              <div className="kpi-forecast-tooltip-line">
                <span style={{ color: "var(--text-muted)" }}>vs previous month</span>
                <span
                  style={{
                    color: tooltip.prevDiff >= 0 ? "#34d399" : "#fca5a5",
                    fontWeight: 600,
                  }}
                >
                  {signedExact(tooltip.prevDiff)}
                  {tooltip.prevPct !== null ? ` (${signedPct(tooltip.prevPct)})` : ""}
                </span>
              </div>
            )}
          </div>
        </div>
      )}
      <svg
        ref={svgRef}
        viewBox={`0 0 ${width} ${height}`}
        width="100%"
        role="img"
        aria-label={`${label} forecast versus actual`}
        data-testid="forecast-bars"
      >
        <line x1={pad} y1={height - pad} x2={width - pad} y2={height - pad} stroke="rgba(148,163,184,0.3)" />
        {entries.map((entry, index) => {
          const center = pad + slot * index + slot / 2;
          const hasAny = isKnown(entry.actual) || isKnown(entry.target);
          const isActiveMonth = active?.index === index;
          const isDimmed = active !== null && !isActiveMonth;
          const zoneInfo = hasAny ? forecastTooltip(entry, "month", index > 0 ? entries[index - 1] : null) : null;
          const seriesForZone = defaultSeries(entry);

          return (
            <g
              key={entry.month}
              ref={(el) => { zoneRefs.current[index] = el; }}
              className="kpi-forecast-zone"
              tabIndex={hasAny ? 0 : undefined}
              role={hasAny ? "button" : undefined}
              aria-label={zoneInfo?.summaryText || undefined}
              aria-expanded={hasAny ? isActiveMonth : undefined}
              data-testid={hasAny ? "forecast-month-zone" : undefined}
              data-month={entry.month}
              onMouseEnter={hasAny ? () => { if (!pinned) setHovered({ index, series: seriesForZone }); } : undefined}
              onMouseLeave={hasAny ? () => { if (!pinned) setHovered(null); } : undefined}
              onFocus={hasAny ? () => { if (!pinned) setHovered({ index, series: seriesForZone }); } : undefined}
              onBlur={hasAny ? (event) => {
                if (!rootRef.current?.contains(event.relatedTarget) && !pinned) setHovered(null);
              } : undefined}
              onClick={hasAny ? () => togglePin(index, seriesForZone) : undefined}
              onKeyDown={hasAny ? (event) => {
                if (event.key === "ArrowRight") {
                  event.preventDefault();
                  moveFocus(index, 1);
                } else if (event.key === "ArrowLeft") {
                  event.preventDefault();
                  moveFocus(index, -1);
                } else if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  togglePin(index, seriesForZone);
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  setPinned(null);
                  setHovered(null);
                }
              } : undefined}
              style={{ cursor: hasAny ? "pointer" : "default", outline: "none" }}
            >
              {hasAny && (
                <rect
                  x={pad + slot * index + 2}
                  y={2}
                  width={Math.max(0, slot - 4)}
                  height={height - 4}
                  rx="6"
                  fill={isActiveMonth ? "rgba(255,255,255,0.06)" : "transparent"}
                />
              )}
              {isKnown(entry.target) && (
                <>
                  <rect
                    tabIndex={-1}
                    data-testid="forecast-bar-target"
                    data-month={entry.month}
                    onMouseEnter={(event) => { event.stopPropagation(); if (!pinned) setHovered({ index, series: "target" }); }}
                    onFocus={(event) => { event.stopPropagation(); if (!pinned) setHovered({ index, series: "target" }); }}
                    onClick={(event) => { event.stopPropagation(); togglePin(index, "target"); }}
                    x={center - barWidth - 3}
                    y={y(entry.target)}
                    width={barWidth}
                    height={height - pad - y(entry.target)}
                    rx="3"
                    fill={isActiveMonth ? "rgba(148,163,184,0.68)" : "rgba(148,163,184,0.45)"}
                    opacity={isDimmed ? 0.42 : 1}
                    style={{ cursor: "pointer", outline: "none" }}
                  />
                  <text
                    x={center - barWidth / 2 - 3}
                    y={y(entry.target) - 4}
                    fontSize="8"
                    textAnchor="middle"
                    fill="var(--text-muted)"
                    opacity={isDimmed ? 0.5 : 1}
                  >
                    {formatCompact(entry.target)}
                  </text>
                </>
              )}
              {isKnown(entry.actual) && (
                <>
                  <rect
                    tabIndex={-1}
                    data-testid="forecast-bar-actual"
                    data-month={entry.month}
                    onMouseEnter={(event) => { event.stopPropagation(); if (!pinned) setHovered({ index, series: "actual" }); }}
                    onFocus={(event) => { event.stopPropagation(); if (!pinned) setHovered({ index, series: "actual" }); }}
                    onClick={(event) => { event.stopPropagation(); togglePin(index, "actual"); }}
                    x={center + 3}
                    y={y(entry.actual)}
                    width={barWidth}
                    height={height - pad - y(entry.actual)}
                    rx="3"
                    fill={isActiveMonth ? "rgba(var(--accent-rose-rgb),1)" : "rgba(var(--accent-rgb),0.85)"}
                    opacity={isDimmed ? 0.42 : 1}
                    style={{ cursor: "pointer", outline: "none" }}
                  />
                  <text
                    x={center + barWidth / 2 + 3}
                    y={y(entry.actual) - 4}
                    fontSize="8"
                    textAnchor="middle"
                    fill="var(--accent-soft)"
                    opacity={isDimmed ? 0.5 : 1}
                  >
                    {formatCompact(entry.actual)}
                  </text>
                </>
              )}
              <text x={center} y={height - pad + 12} fontSize="9" textAnchor="middle" fill={isActiveMonth ? "#fff" : "var(--text-muted)"}>
                {entry.label || entry.month}
              </text>
              <text x={center} y={height - 4} fontSize="8" textAnchor="middle" fill="var(--text-secondary)">
                {entry.achieved === null || entry.achieved === undefined ? "--" : `${Math.round(entry.achieved * 100)}%`}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

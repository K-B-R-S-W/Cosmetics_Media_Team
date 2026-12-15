"use client";

import { BarChart3, HelpCircle, Lock, Sparkles, Unlock } from "lucide-react";
import { FALLBACK_POOL_LABEL } from "@/lib/forecastDisplay";
import { parsePredictionSummaryRows, proposedSlot } from "@/lib/forecastNarrative";
import { evaluateEstimateStrength } from "@/lib/forecastStrength";
import {
  FORECAST_PLATFORM_LIST,
  formatCalibrationAdjustment,
  formatForecastLockCopy,
  formatPlatformDisplayName,
  formatRepetitionRisk,
} from "../analyzerHelpers";

function hasNumericRange(pred) {
  return Boolean(
    pred
    && String(pred.status || "ok").toLowerCase() === "ok"
    && pred.p50 !== null
    && pred.p50 !== undefined
    && Number.isFinite(Number(pred.p50)),
  );
}

function pillBadgeStyle(tone) {
  if (tone === "green") {
    return { background: "rgba(16, 185, 129, 0.15)", border: "1px solid rgba(16, 185, 129, 0.35)", color: "#6ee7b7" };
  }
  if (tone === "amber") {
    return { background: "rgba(245, 158, 11, 0.15)", border: "1px solid rgba(245, 158, 11, 0.35)", color: "#fcd34d" };
  }
  if (tone === "red") {
    return { background: "rgba(239, 68, 68, 0.15)", border: "1px solid rgba(239, 68, 68, 0.35)", color: "#fca5a5" };
  }
  if (tone === "info") {
    return { background: "rgba(6, 182, 212, 0.15)", border: "1px solid rgba(6, 182, 212, 0.35)", color: "#67e8f9" };
  }
  return { background: "rgba(148, 163, 184, 0.12)", border: "1px solid rgba(148, 163, 184, 0.3)", color: "var(--text-secondary)" };
}

function strengthTone(level) {
  if (level === "High") return "green";
  if (level === "Medium") return "amber";
  if (level === "Low") return "red";
  return "neutral";
}

function overlapTone(label) {
  if (label === "High") return "red";
  if (label === "Moderate") return "amber";
  if (label === "Low") return "green";
  return "neutral";
}

function calibrationTone(calibrationFactor) {
  const val = Number(calibrationFactor);
  if (!Number.isFinite(val) || Math.abs(val - 1.0) < 0.001) return "neutral";
  return "info";
}

function strengthDotColor(level) {
  if (level === "High") return "var(--pass)";
  if (level === "Medium") return "var(--recommended)";
  if (level === "Low") return "var(--must-fix)";
  return "var(--text-muted)";
}

function calibrationDotColor(calibrationFactor) {
  const val = Number(calibrationFactor);
  if (!Number.isFinite(val) || Math.abs(val - 1.0) < 0.001) return "var(--text-muted)";
  return "var(--accent-cyan)";
}

export default function ReportForecastCard({
  predictions = null,
  selectedPlatform = "tiktok",
  onSelectPlatform = null,
  prediction = null,
  forecastState,
  isLocked = false,
  classificationMissing = false,
  forecastLocked,
  forecastLockedReason,
  narrativeSlot,
  onOpenDiagnostics,
}) {
  const hasAnyForecast = Boolean(
    predictions
      ? Object.values(predictions).some(Boolean)
      : prediction,
  );
  const selectedIsMissingOlder = Boolean(!isLocked && hasAnyForecast && !prediction);
  const showDetailLocked = isLocked || (!selectedIsMissingOlder && forecastLocked);

  const lockCopy = formatForecastLockCopy({
    isLocked,
    classificationMissing,
    unavailable: Boolean(forecastState?.unavailable),
    insufficient: Boolean(forecastState?.insufficient),
  });

  const platformName = formatPlatformDisplayName(selectedPlatform || prediction?.platform);
  const strength = prediction ? evaluateEstimateStrength(prediction) : null;
  const repetition = prediction ? formatRepetitionRisk(prediction.noveltyRisk) : null;
  const calibration = prediction ? formatCalibrationAdjustment(prediction.calibrationFactor) : null;
  const summaryParsed = prediction?.narrative ? parsePredictionSummaryRows(prediction.narrative) : { heading: null, rows: [] };
  const slot = prediction ? proposedSlot(prediction) : null;

  return (
    <div>
      <div className="glass-panel" data-testid="performance-forecast-card" style={{ padding: "24px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "16px", gap: "8px", flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <BarChart3 size={18} color="var(--accent-pink)" />
            <h3 style={{ fontSize: "16px", fontWeight: "700" }}>Expected 7-day views</h3>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", justifyContent: "flex-end" }}>
            {showDetailLocked ? (
              <span data-testid="forecast-status-badge" className="badge must-fix" style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                <Lock size={12} />
                <span>{lockCopy.badge}</span>
              </span>
            ) : (
              <span data-testid="forecast-status-badge" className="badge pass" style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                <Unlock size={12} />
                <span>{selectedIsMissingOlder ? "Unavailable" : lockCopy.badge}</span>
              </span>
            )}
            {forecastState?.fallbackPool && (
              <span
                data-testid="fallback-pool-label"
                style={{
                  padding: "3px 8px", borderRadius: "6px",
                  background: "rgba(245, 158, 11, 0.14)", border: "1px solid rgba(245, 158, 11, 0.35)",
                  color: "#fcd34d", fontSize: "10px", fontWeight: "800",
                }}
              >
                {FALLBACK_POOL_LABEL}
              </span>
            )}
          </div>
        </div>

        {!isLocked && hasAnyForecast && predictions && (
          <div
            data-testid="forecast-platform-rows"
            style={{ display: "flex", flexDirection: "column", gap: "8px", marginBottom: "18px" }}
          >
            {FORECAST_PLATFORM_LIST.map(({ id, label, autoTracking }) => {
              const rowPred = predictions[id] || null;
              const isSelected = selectedPlatform === id;
              const ok = hasNumericRange(rowPred);
              return (
                <button
                  key={id}
                  type="button"
                  data-testid={`forecast-platform-row-${id}`}
                  aria-pressed={isSelected}
                  onClick={() => onSelectPlatform && onSelectPlatform(id)}
                  style={{
                    width: "100%",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: "12px",
                    padding: "11px 14px",
                    borderRadius: "10px",
                    textAlign: "left",
                    cursor: "pointer",
                    background: isSelected ? "rgba(var(--accent-rgb), 0.14)" : "rgba(0,0,0,0.22)",
                    border: isSelected ? "1px solid var(--accent-pink)" : "1px solid var(--border-subtle)",
                    boxShadow: isSelected ? "0 0 0 1px rgba(var(--accent-rgb), 0.25)" : "none",
                    color: "#fff",
                  }}
                >
                  <div style={{ display: "flex", flexDirection: "column", alignItems: "flex-start", gap: "4px", minWidth: 0 }}>
                    <span style={{ fontSize: "13px", fontWeight: "700" }}>{label}</span>
                    {!autoTracking && (
                      <span
                        data-testid={`${id}-no-tracking-note`}
                        style={{
                          fontSize: "10px", color: "var(--text-muted)", fontWeight: "600",
                          padding: "1px 6px", borderRadius: "999px",
                          background: "rgba(255,255,255,0.04)", border: "1px solid var(--border-subtle)",
                        }}
                      >
                        No automatic tracking yet
                      </span>
                    )}
                  </div>
                  <div style={{ textAlign: "right", flexShrink: 0, fontVariantNumeric: "tabular-nums" }}>
                    {ok ? (
                      <>
                        <div style={{ fontSize: "14px", fontWeight: "800", color: "#fff" }}>
                          {Number(rowPred.p25 || 0).toLocaleString()} - {Number(rowPred.p75 || 0).toLocaleString()}
                        </div>
                        <div style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "1px" }}>
                          typical ~{Number(rowPred.p50 || 0).toLocaleString()}
                        </div>
                      </>
                    ) : rowPred ? (
                      <span style={{ fontSize: "11px", color: "var(--recommended)", fontWeight: "600" }}>
                        Not enough data
                      </span>
                    ) : (
                      <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                        No forecast for this older report
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {selectedIsMissingOlder ? (
          <div
            data-testid="forecast-older-report-missing"
            style={{
              padding: "18px 14px", textAlign: "center", borderRadius: "10px",
              background: "rgba(148, 163, 184, 0.08)", border: "1px dashed var(--border-subtle)",
            }}
          >
            <p style={{ fontSize: "13px", fontWeight: "700", color: "#fff" }}>
              No forecast for this older report
            </p>
            <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "4px" }}>
              Select another platform above to view the forecast saved with this report.
            </p>
          </div>
        ) : showDetailLocked ? (
          <div style={{
            padding: "20px 14px", textAlign: "center", borderRadius: "10px",
            background: "rgba(239, 68, 68, 0.08)", border: "1px dashed var(--must-fix)",
          }}>
            <Lock size={28} color="var(--must-fix)" style={{ margin: "0 auto 8px" }} />
            <p data-testid="forecast-locked-heading" style={{ fontSize: "13px", fontWeight: "700", color: "#fff" }}>
              {lockCopy.heading}
            </p>
            <p data-testid="forecast-locked-reason" style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "6px", lineHeight: 1.4 }}>
              {forecastLockedReason}
            </p>
          </div>
        ) : prediction ? (
          <>
            <div
              style={{
                textAlign: "center",
                padding: "16px 14px",
                borderRadius: "10px",
                background: "rgba(0,0,0,0.22)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <p data-testid="forecast-range-label" style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "700" }}>
                {platformName} — likely range after 7 days
              </p>
              <p style={{ fontSize: "28px", fontWeight: "800", marginTop: "4px", letterSpacing: "-0.5px", fontVariantNumeric: "tabular-nums" }}>
                {Number(prediction.p25 || 0).toLocaleString()} - {Number(prediction.p75 || 0).toLocaleString()}
              </p>
              <p data-testid="forecast-midpoint-label" style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "2px" }}>
                Most likely around {Number(prediction.p50 || 0).toLocaleString()} views
              </p>
            </div>

            <div style={{ marginTop: "14px", display: "flex", flexDirection: "column", gap: "8px", fontSize: "12px" }}>
              <div style={{ padding: "10px 12px", borderRadius: "8px", background: "rgba(0,0,0,0.2)", border: "1px solid var(--border-subtle)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: "7px", color: "var(--text-secondary)", fontWeight: "600" }}>
                    <span aria-hidden="true" style={{ width: "7px", height: "7px", borderRadius: "50%", background: strengthDotColor(strength?.level), flexShrink: 0 }} />
                    Estimate strength
                  </span>
                  <span
                    data-testid="estimate-strength-value"
                    data-tone={strengthTone(strength?.level)}
                    style={{
                      ...pillBadgeStyle(strengthTone(strength?.level)),
                      padding: "2px 9px",
                      borderRadius: "999px",
                      fontSize: "11px",
                      fontWeight: "700",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {strength?.level || "Not available"}
                  </span>
                </div>
                {strength?.reason && (
                  <p style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "3px", paddingLeft: "14px" }}>
                    {strength.reason}
                  </p>
                )}
              </div>

              <div style={{ padding: "10px 12px", borderRadius: "8px", background: "rgba(0,0,0,0.2)", border: "1px solid var(--border-subtle)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: "7px", color: "var(--text-secondary)", fontWeight: "600" }}>
                    <span aria-hidden="true" style={{ width: "7px", height: "7px", borderRadius: "50%", background: repetition.color, flexShrink: 0 }} />
                    Overlap with recent posts
                  </span>
                  <span
                    data-testid="repetition-risk-value"
                    data-tone={overlapTone(repetition.label)}
                    style={{
                      ...pillBadgeStyle(overlapTone(repetition.label)),
                      color: repetition.color,
                      padding: "2px 9px",
                      borderRadius: "999px",
                      fontSize: "11px",
                      fontWeight: "700",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {repetition.label}
                  </span>
                </div>
                <p style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "3px", paddingLeft: "14px" }}>
                  {repetition.detail}
                </p>
              </div>

              <div style={{ padding: "10px 12px", borderRadius: "8px", background: "rgba(0,0,0,0.2)", border: "1px solid var(--border-subtle)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                  <span style={{ display: "inline-flex", alignItems: "center", gap: "7px", color: "var(--text-secondary)", fontWeight: "600" }}>
                    <span aria-hidden="true" style={{ width: "7px", height: "7px", borderRadius: "50%", background: calibrationDotColor(prediction.calibrationFactor), flexShrink: 0 }} />
                    Past-result adjustment
                  </span>
                  <span
                    data-testid="calibration-adjustment-value"
                    data-tone={calibrationTone(prediction.calibrationFactor)}
                    style={{
                      ...pillBadgeStyle(calibrationTone(prediction.calibrationFactor)),
                      padding: "2px 9px",
                      borderRadius: "999px",
                      fontSize: "11px",
                      fontWeight: "700",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {calibration.label}
                  </span>
                </div>
                <p style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "3px", paddingLeft: "14px" }}>
                  {calibration.detail}
                </p>
              </div>
            </div>

            <div style={{ marginTop: "12px" }}>
              <button
                type="button"
                data-testid="open-forecast-diagnostics"
                onClick={onOpenDiagnostics}
                style={{
                  width: "100%",
                  justifyContent: "center",
                  fontSize: "12px", fontWeight: "700", color: "var(--accent-cyan)",
                  background: "rgba(6, 182, 212, 0.08)", border: "1px solid rgba(6, 182, 212, 0.25)",
                  padding: "9px 12px", borderRadius: "8px", cursor: "pointer", display: "flex", alignItems: "center", gap: "6px",
                }}
              >
                <HelpCircle size={14} /> How is this calculated?
              </button>
            </div>

            {summaryParsed.rows.length > 0 ? (
              <div
                data-testid="forecast-narrative"
                style={{
                  marginTop: "14px",
                  padding: "12px 14px",
                  borderRadius: "10px",
                  background: "rgba(0,0,0,0.2)",
                  border: "1px solid var(--border-subtle)",
                }}
              >
                <p style={{ fontSize: "11px", fontWeight: "800", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.04em", marginBottom: "8px" }}>
                  Prediction summary
                </p>
                <dl data-testid="forecast-summary-list" style={{ display: "flex", flexDirection: "column", gap: "8px", margin: 0, fontSize: "12px" }}>
                  {summaryParsed.rows.map((row) => {
                    const normalizedLabel = row.label.replace(/^Competitor Benchmark$/i, "Competitor benchmark").replace(/^Timing Fit$/i, "Timing fit");
                    return (
                      <div key={row.label} style={{ display: "grid", gridTemplateColumns: "104px minmax(0, 1fr)", gap: "8px", alignItems: "baseline" }}>
                        <dt style={{ color: "var(--text-muted)", fontWeight: "700", fontSize: "11px" }}>{normalizedLabel}</dt>
                        <dd style={{ margin: 0, color: "var(--text-secondary)", lineHeight: 1.45 }}>{row.value}</dd>
                      </div>
                    );
                  })}
                </dl>
              </div>
            ) : narrativeSlot}

            <div
              data-testid="forecast-slot"
              style={{
                marginTop: "10px",
                padding: "10px 12px",
                borderRadius: "8px",
                background: "rgba(255,255,255,0.03)",
                border: "1px solid var(--border-subtle)",
                fontSize: "12px",
                color: "var(--text-secondary)",
                lineHeight: 1.45,
              }}
            >
              <span style={{ fontWeight: "700", color: "#fff" }}>Proposed window: </span>
              {slot?.label}
              {slot?.note && <span> — {slot.note}</span>}
            </div>
          </>
        ) : (
          <div style={{ textAlign: "center", padding: "24px 12px" }}>
            <Sparkles size={24} color="var(--accent-purple)" style={{ margin: "0 auto 8px" }} />
            <p style={{ fontSize: "13px", fontWeight: "700", color: "#fff" }}>Forecast Model Ready</p>
            <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "4px" }}>
              Predictions activate when post actuals are calibrated.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

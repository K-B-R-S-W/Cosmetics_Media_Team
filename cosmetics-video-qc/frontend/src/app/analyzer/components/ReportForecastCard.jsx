"use client";

import { BarChart3, HelpCircle, Lock, Sparkles, Unlock } from "lucide-react";
import { FALLBACK_POOL_LABEL } from "@/lib/forecastDisplay";
import { proposedSlot } from "@/lib/forecastNarrative";
import { evaluateEstimateStrength } from "@/lib/forecastStrength";
import {
  FORECAST_PLATFORM_LIST,
  formatCalibrationAdjustment,
  formatForecastLockCopy,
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

  const strength = prediction ? evaluateEstimateStrength(prediction) : null;
  const repetition = prediction ? formatRepetitionRisk(prediction.noveltyRisk) : null;
  const calibration = prediction ? formatCalibrationAdjustment(prediction.calibrationFactor) : null;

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
            style={{ display: "flex", flexDirection: "column", gap: "8px", marginBottom: "16px" }}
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
                    gap: "10px",
                    padding: "10px 12px",
                    borderRadius: "10px",
                    textAlign: "left",
                    cursor: "pointer",
                    background: isSelected ? "rgba(244, 63, 94, 0.12)" : "rgba(0,0,0,0.22)",
                    border: isSelected ? "1px solid var(--accent-pink)" : "1px solid var(--border-subtle)",
                    color: "#fff",
                  }}
                >
                  <div style={{ display: "flex", flexDirection: "column", gap: "2px", minWidth: 0 }}>
                    <span style={{ fontSize: "13px", fontWeight: "700" }}>{label}</span>
                    {!autoTracking && (
                      <span
                        data-testid={`${id}-no-tracking-note`}
                        style={{ fontSize: "10px", color: "var(--text-muted)", fontWeight: "600" }}
                      >
                        No automatic tracking yet
                      </span>
                    )}
                  </div>
                  <div style={{ textAlign: "right", flexShrink: 0 }}>
                    {ok ? (
                      <>
                        <div style={{ fontSize: "13px", fontWeight: "800", color: "#fff" }}>
                          {Number(rowPred.p25 || 0).toLocaleString()} - {Number(rowPred.p75 || 0).toLocaleString()}
                        </div>
                        <div style={{ fontSize: "11px", color: "var(--text-secondary)" }}>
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
            <div style={{ textAlign: "center", padding: "16px 0", borderBottom: "1px solid var(--border-subtle)" }}>
              <p data-testid="forecast-range-label" style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "700" }}>
                Likely range after 7 days
              </p>
              <p style={{ fontSize: "28px", fontWeight: "800", marginTop: "4px", letterSpacing: "-0.5px" }}>
                {Number(prediction.p25 || 0).toLocaleString()} - {Number(prediction.p75 || 0).toLocaleString()}
              </p>
              <p data-testid="forecast-midpoint-label" style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "2px" }}>
                Most likely around {Number(prediction.p50 || 0).toLocaleString()} views
              </p>
            </div>

            <div style={{ marginTop: "16px", display: "flex", flexDirection: "column", gap: "12px", fontSize: "12px" }}>
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", gap: "8px" }}>
                  <span style={{ color: "var(--text-muted)" }}>Estimate strength</span>
                  <span data-testid="estimate-strength-value" style={{ fontWeight: "700", color: "#fff" }}>
                    {strength?.level || "Not available"}
                  </span>
                </div>
                {strength?.reason && (
                  <p style={{ fontSize: "11px", color: "var(--text-secondary)", marginTop: "2px" }}>
                    {strength.reason}
                  </p>
                )}
              </div>

              <div>
                <div style={{ display: "flex", justifyContent: "space-between", gap: "8px" }}>
                  <span style={{ color: "var(--text-muted)" }}>Overlap with recent posts</span>
                  <span data-testid="repetition-risk-value" style={{ fontWeight: "700", color: repetition.color }}>
                    {repetition.label}
                  </span>
                </div>
                <p style={{ fontSize: "11px", color: "var(--text-secondary)", marginTop: "2px" }}>
                  {repetition.detail}
                </p>
              </div>

              <div>
                <div style={{ display: "flex", justifyContent: "space-between", gap: "8px", alignItems: "center" }}>
                  <span style={{ color: "var(--text-muted)" }}>Past-result adjustment</span>
                  <span data-testid="calibration-adjustment-value" style={{ fontWeight: "700", color: "var(--accent-cyan)" }}>
                    {calibration.label}
                  </span>
                </div>
                <p style={{ fontSize: "11px", color: "var(--text-secondary)", marginTop: "2px" }}>
                  {calibration.detail}
                </p>
              </div>
            </div>

            <div style={{ marginTop: "14px", display: "flex", justifyContent: "flex-end" }}>
              <button
                type="button"
                data-testid="open-forecast-diagnostics"
                onClick={onOpenDiagnostics}
                style={{
                  fontSize: "11px", fontWeight: "600", color: "var(--accent-cyan)",
                  background: "rgba(6, 182, 212, 0.08)", border: "1px solid rgba(6, 182, 212, 0.2)",
                  padding: "6px 10px", borderRadius: "6px", cursor: "pointer", display: "flex", alignItems: "center", gap: "5px",
                }}
              >
                <HelpCircle size={12} /> How is this calculated?
              </button>
            </div>

            {narrativeSlot}
            <div style={{ marginTop: "10px", fontSize: "12px", color: "var(--text-muted)" }} data-testid="forecast-slot">
              <span style={{ fontWeight: "700", color: "#fff" }}>Proposed window: </span>
              {proposedSlot(prediction).label}
              {proposedSlot(prediction).note && (
                <span> — {proposedSlot(prediction).note}</span>
              )}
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

"use client";

import { BarChart3, Eye, Lock, Sparkles, Unlock } from "lucide-react";
import { FALLBACK_POOL_LABEL } from "@/lib/forecastDisplay";
import { proposedSlot } from "@/lib/forecastNarrative";
import { formatRepetitionRisk } from "../analyzerHelpers";

export default function ReportForecastCard({
  prediction,
  forecastState,
  forecastLocked,
  forecastLockedReason,
  narrativeSlot,
  onOpenDiagnostics,
}) {
  return (
    <div>
      <div className="glass-panel" data-testid="performance-forecast-card" style={{ padding: "24px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "16px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <BarChart3 size={18} color="var(--accent-pink)" />
            <h3 style={{ fontSize: "16px", fontWeight: "700" }}>Performance Forecast</h3>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", justifyContent: "flex-end" }}>
            {forecastLocked ? (
              <span className="badge must-fix" style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                <Lock size={12} />
                <span>LOCKED</span>
              </span>
            ) : (
              <span className="badge pass" style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                <Unlock size={12} />
                <span>UNLOCKED</span>
              </span>
            )}
            {forecastState.fallbackPool && (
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

        {forecastLocked ? (
          <div style={{
            padding: "20px 14px", textAlign: "center", borderRadius: "10px",
            background: "rgba(239, 68, 68, 0.08)", border: "1px dashed var(--must-fix)",
          }}>
            <Lock size={28} color="var(--must-fix)" style={{ margin: "0 auto 8px" }} />
            <p style={{ fontSize: "13px", fontWeight: "700", color: "#fff" }}>
              {forecastState.unavailable
                ? "Prediction unavailable"
                : forecastState.insufficient
                  ? "Not enough data to forecast"
                  : "Forecast Distribution Locked"}
            </p>
            <p data-testid="forecast-locked-reason" style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "6px", lineHeight: 1.4 }}>
              {forecastLockedReason}
            </p>
          </div>
        ) : prediction ? (
          <>
            <div style={{ textAlign: "center", padding: "16px 0", borderBottom: "1px solid var(--border-subtle)" }}>
              <p style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "700" }}>ESTIMATED 7-DAY VIEWS (p25 - p75)</p>
              <p style={{ fontSize: "28px", fontWeight: "800", marginTop: "4px", letterSpacing: "-0.5px" }}>
                {Number(prediction.p25 || 0).toLocaleString()} - {Number(prediction.p75 || 0).toLocaleString()}
              </p>
              <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "2px" }}>
                Median ~{Number(prediction.p50 || 0).toLocaleString()} views
              </p>
            </div>

            <div style={{ marginTop: "16px", display: "flex", flexDirection: "column", gap: "10px", fontSize: "12px" }}>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ color: "var(--text-muted)" }}>Confidence Score:</span>
                <span style={{ fontWeight: "700", color: "#fff" }}>
                  {prediction.confidence != null ? `${prediction.confidence}%` : "--"}
                </span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ color: "var(--text-muted)" }}>Repetition Risk:</span>
                {(() => {
                  const repetition = formatRepetitionRisk(prediction.noveltyRisk);
                  return (
                    <span data-testid="repetition-risk-value" style={{ fontWeight: "700", color: repetition.color }}>
                      {repetition.label}
                    </span>
                  );
                })()}
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ color: "var(--text-muted)" }}>Calibration Factor:</span>
                <span style={{ fontWeight: "700", color: "var(--accent-cyan)" }}>
                  {Number(prediction.calibrationFactor || 1.0).toFixed(3)}x
                </span>
              </div>
            </div>

            <div style={{ marginTop: "14px", display: "flex", justifyContent: "flex-end" }}>
              <button
                onClick={onOpenDiagnostics}
                style={{
                  fontSize: "11px", fontWeight: "600", color: "var(--accent-cyan)",
                  background: "rgba(6, 182, 212, 0.08)", border: "1px solid rgba(6, 182, 212, 0.2)",
                  padding: "4px 8px", borderRadius: "6px", cursor: "pointer", display: "flex", alignItems: "center", gap: "4px",
                }}
              >
                <Eye size={12} /> View Accuracy Diagnostics
              </button>
            </div>

            {narrativeSlot}
            <div style={{ marginTop: "10px", fontSize: "12px", color: "var(--text-muted)" }} data-testid="forecast-slot">
              <span style={{ fontWeight: "700", color: "#fff" }}>Proposed window: </span>
              {proposedSlot(prediction).available
                ? proposedSlot(prediction).label
                : proposedSlot(prediction).label}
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

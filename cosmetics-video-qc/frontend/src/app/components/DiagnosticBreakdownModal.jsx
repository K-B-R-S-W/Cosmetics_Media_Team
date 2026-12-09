"use client";

import { useState, useEffect } from "react";
import {
  X,
  Layers,
  User,
  Sparkles,
  Clock,
  Smartphone,
  ShieldCheck,
  RefreshCw,
  BarChart3,
} from "lucide-react";
import { formatAccuracyReading } from "@/lib/forecastStrength";
import {
  FORECAST_PLATFORM_LIST,
  formatCalibrationAdjustment,
  formatPlatformDisplayName,
  formatRepetitionRisk,
  formatUsedPoolTier,
} from "../analyzer/analyzerHelpers";

function formatMetricValue(val, fallback = "not available") {
  return val !== null && val !== undefined && val !== "" ? val : fallback;
}

export default function DiagnosticBreakdownModal({
  isOpen = false,
  onClose = () => {},
  prediction = null,
  platform = null,
}) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [fetchError, setFetchError] = useState(false);
  const [activeTab, setActiveTab] = useState("presenter");

  const fetchData = async () => {
    setLoading(true);
    setFetchError(false);
    try {
      const res = await fetch("/api/prediction/calibration");
      const json = await res.json();
      if (res.ok && json.success) {
        setData(json);
      } else {
        setData(null);
        setFetchError(true);
      }
    } catch (err) {
      console.error("Failed to load calibration diagnostics:", err);
      setData(null);
      setFetchError(true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      fetchData();
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const onKeyDown = (event) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const breakdown = data?.breakdown || {};
  const selectedPlatformName = formatPlatformDisplayName(platform || prediction?.platform);
  const hasRange = Boolean(
    prediction
    && String(prediction.status || "ok").toLowerCase() === "ok"
    && prediction.p50 !== null
    && prediction.p50 !== undefined
    && Number.isFinite(Number(prediction.p50)),
  );
  const poolSize = Number(prediction?.selectedPoolSize ?? 0);
  const hasPool = Boolean(prediction && poolSize > 0);
  const poolTier = hasPool ? formatUsedPoolTier(prediction) : null;
  const hasSpread = Boolean(
    prediction
    && prediction.presenterSpreadMultiplier !== null
    && prediction.presenterSpreadMultiplier !== undefined
    && Number.isFinite(Number(prediction.presenterSpreadMultiplier)),
  );
  const repetition = prediction?.noveltyRisk ? formatRepetitionRisk(prediction.noveltyRisk) : null;
  const hasTiming = Boolean(
    prediction
    && prediction.timingScore !== null
    && prediction.timingScore !== undefined
    && Number.isFinite(Number(prediction.timingScore)),
  );
  const hasCalibration = Boolean(
    prediction
    && prediction.calibrationFactor !== null
    && prediction.calibrationFactor !== undefined
    && Number.isFinite(Number(prediction.calibrationFactor)),
  );
  const calDisplay = hasCalibration ? formatCalibrationAdjustment(prediction.calibrationFactor) : null;

  const totalSamples = Number(data?.totalSamples ?? 0);
  const hasGlobalSamples = totalSamples > 0 && data?.overallMape != null;
  const accuracyReading = formatAccuracyReading(data?.overallMape, totalSamples);

  const tabs = [
    { id: "presenter", label: "Presenter", icon: User },
    { id: "novelty", label: "Overlap", icon: Sparkles },
    { id: "format", label: "Format", icon: Layers },
    { id: "timing", label: "Timing", icon: Clock },
    { id: "platform", label: "Platform", icon: Smartphone },
    { id: "calibration", label: "Past adjustments", icon: ShieldCheck },
  ];

  const platformRows = FORECAST_PLATFORM_LIST.map(({ id, label }) => {
    const raw = breakdown.by_platform?.[id] || null;
    return {
      id,
      label,
      count: raw ? Number(raw.count ?? 0) : 0,
      mape: raw && raw.mape != null ? raw.mape : null,
    };
  });

  return (
    <div
      data-testid="diagnostics-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="diagnostics-modal-title"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 1000,
        backgroundColor: "rgba(0, 0, 0, 0.8)",
        backdropFilter: "blur(10px)",
        WebkitBackdropFilter: "blur(10px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="glass-panel"
        data-testid="diagnostics-modal"
        style={{
          backgroundColor: "var(--bg-secondary)",
          border: "1px solid var(--border-subtle)",
          borderRadius: "var(--radius-lg)",
          maxWidth: "880px",
          width: "100%",
          maxHeight: "88vh",
          display: "flex",
          flexDirection: "column",
          boxShadow: "0 24px 48px -12px rgba(0, 0, 0, 0.7), 0 0 0 1px rgba(255, 255, 255, 0.08)",
          overflow: "hidden",
          animation: "fadeInUp 0.2s var(--ease-out) forwards",
        }}
      >
        {/* Modal Header */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "18px 24px",
            borderBottom: "1px solid var(--border-subtle)",
            background: "rgba(0, 0, 0, 0.25)",
            gap: "12px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "12px", minWidth: 0 }}>
            <div
              style={{
                padding: "10px",
                borderRadius: "10px",
                background: "rgba(6, 182, 212, 0.12)",
                color: "var(--accent-cyan)",
                border: "1px solid rgba(6, 182, 212, 0.25)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              }}
            >
              <BarChart3 size={20} />
            </div>
            <div style={{ minWidth: 0 }}>
              <h2
                id="diagnostics-modal-title"
                data-testid="diagnostics-modal-title"
                style={{ fontSize: "16px", fontWeight: "800", color: "#fff", letterSpacing: "-0.3px" }}
              >
                How this forecast is calculated
              </h2>
              <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "2px" }}>
                What went into this video&apos;s estimate and how past linked posts have tracked
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close"
            data-testid="diagnostics-modal-close"
            onClick={onClose}
            style={{
              background: "rgba(255, 255, 255, 0.05)",
              border: "1px solid var(--border-subtle)",
              color: "var(--text-secondary)",
              cursor: "pointer",
              padding: "6px",
              borderRadius: "8px",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <X size={18} />
          </button>
        </div>

        <div style={{ overflowY: "auto", flex: 1 }}>
          {/* Selected Platform Summary */}
          <div
            data-testid="modal-selected-platform-summary"
            style={{
              padding: "18px 24px",
              borderBottom: "1px solid var(--border-subtle)",
              background: "rgba(6, 182, 212, 0.05)",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: "8px", marginBottom: "12px" }}>
              <h3 style={{ fontSize: "13px", fontWeight: "800", color: "#fff" }}>
                This video on {selectedPlatformName}
              </h3>
              <span data-testid="modal-selected-range" style={{ fontSize: "13px", fontWeight: "700", color: "var(--accent-cyan)" }}>
                {hasRange
                  ? `${Number(prediction.p25 || 0).toLocaleString()} - ${Number(prediction.p75 || 0).toLocaleString()} views (most likely ~${Number(prediction.p50 || 0).toLocaleString()})`
                  : "Likely range: not available"}
              </span>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "10px", fontSize: "12px" }}>
              <div style={{ padding: "10px 12px", borderRadius: "8px", background: "rgba(0,0,0,0.25)", border: "1px solid var(--border-subtle)" }}>
                <span style={{ fontSize: "10px", color: "var(--text-muted)", fontWeight: "700", display: "block" }}>Comparison group</span>
                <span data-testid="modal-factor-pool" style={{ color: "#fff", fontWeight: "600" }}>
                  {hasPool ? `${poolSize} posts (${poolTier})` : "not available"}
                </span>
              </div>
              <div style={{ padding: "10px 12px", borderRadius: "8px", background: "rgba(0,0,0,0.25)", border: "1px solid var(--border-subtle)" }}>
                <span style={{ fontSize: "10px", color: "var(--text-muted)", fontWeight: "700", display: "block" }}>Presenter spread</span>
                <span data-testid="modal-factor-presenter" style={{ color: "#fff", fontWeight: "600" }}>
                  {hasSpread
                    ? `${prediction.isNewPresenter ? "New presenter" : "Established"} (${Number(prediction.presenterSpreadMultiplier).toFixed(2)}×)`
                    : "not available"}
                </span>
              </div>
              <div style={{ padding: "10px 12px", borderRadius: "8px", background: "rgba(0,0,0,0.25)", border: "1px solid var(--border-subtle)" }}>
                <span style={{ fontSize: "10px", color: "var(--text-muted)", fontWeight: "700", display: "block" }}>Overlap adjustment</span>
                <span data-testid="modal-factor-novelty" style={{ color: repetition ? repetition.color : "var(--text-muted)", fontWeight: "600" }}>
                  {formatMetricValue(repetition?.label)}
                </span>
              </div>
              <div style={{ padding: "10px 12px", borderRadius: "8px", background: "rgba(0,0,0,0.25)", border: "1px solid var(--border-subtle)" }}>
                <span style={{ fontSize: "10px", color: "var(--text-muted)", fontWeight: "700", display: "block" }}>Posting time score</span>
                <span data-testid="modal-factor-timing" style={{ color: "#fff", fontWeight: "600" }}>
                  {hasTiming ? Number(prediction.timingScore).toFixed(2) : "not available"}
                </span>
              </div>
              <div style={{ padding: "10px 12px", borderRadius: "8px", background: "rgba(0,0,0,0.25)", border: "1px solid var(--border-subtle)" }}>
                <span style={{ fontSize: "10px", color: "var(--text-muted)", fontWeight: "700", display: "block" }}>Past-result adjustment</span>
                <span data-testid="modal-factor-calibration" style={{ color: "#fff", fontWeight: "600" }}>
                  {formatMetricValue(calDisplay?.label)}
                </span>
              </div>
            </div>
          </div>

          {/* Global History Section */}
          <div
            data-testid="modal-global-history"
            style={{
              padding: "18px 24px",
              borderBottom: "1px solid var(--border-subtle)",
              background: "rgba(0, 0, 0, 0.15)",
            }}
          >
            <div style={{ fontSize: "11px", fontWeight: "800", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "10px" }}>
              Across all linked posts
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "12px" }}>
              <div style={{ padding: "14px", borderRadius: "10px", background: "rgba(0, 0, 0, 0.25)", border: "1px solid var(--border-subtle)" }}>
                <span style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", display: "block" }}>
                  Average accuracy
                </span>
                <span style={{ fontSize: "16px", fontWeight: "800", color: "#fff", marginTop: "4px", display: "block" }}>
                  {hasGlobalSamples ? accuracyReading.label : "No linked post results yet"}
                </span>
                <span style={{ fontSize: "11px", color: "var(--text-secondary)", display: "block", marginTop: "2px" }}>
                  {hasGlobalSamples ? accuracyReading.detail : "Link published posts to measure real accuracy"}
                </span>
              </div>

              <div style={{ padding: "14px", borderRadius: "10px", background: "rgba(0, 0, 0, 0.25)", border: "1px solid var(--border-subtle)" }}>
                <span style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", display: "block" }}>
                  Linked posts measured
                </span>
                <span style={{ fontSize: "20px", fontWeight: "800", color: "var(--accent-cyan)", marginTop: "4px", display: "block" }}>
                  {data?.totalSamples !== undefined ? data.totalSamples.toLocaleString() : "not available"}
                </span>
                <span style={{ fontSize: "11px", color: "var(--text-secondary)", display: "block", marginTop: "2px" }}>
                  Across all linked posts
                </span>
              </div>

              <div style={{ padding: "14px", borderRadius: "10px", background: "rgba(0, 0, 0, 0.25)", border: "1px solid var(--border-subtle)" }}>
                <span style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", display: "block" }}>
                  Active adjustment rules
                </span>
                <span style={{ fontSize: "20px", fontWeight: "800", color: "var(--pass)", marginTop: "4px", display: "block" }}>
                  {data?.calibrationFactors ? data.calibrationFactors.length : "not available"}
                </span>
                <span style={{ fontSize: "11px", color: "var(--text-secondary)", display: "block", marginTop: "2px" }}>
                  Learned from past linked posts
                </span>
              </div>
            </div>
          </div>

          {/* Segment Tabs */}
          <div
            style={{
              display: "flex",
              borderBottom: "1px solid var(--border-subtle)",
              padding: "0 24px",
              background: "rgba(0, 0, 0, 0.2)",
              overflowX: "auto",
              gap: "6px",
            }}
          >
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  data-testid={`diagnostics-tab-${tab.id}`}
                  onClick={() => setActiveTab(tab.id)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "8px",
                    padding: "12px 14px",
                    fontSize: "12px",
                    fontWeight: "700",
                    border: "none",
                    borderBottom: isActive ? "2px solid var(--accent-cyan)" : "2px solid transparent",
                    background: isActive ? "rgba(6, 182, 212, 0.08)" : "transparent",
                    color: isActive ? "var(--accent-cyan)" : "var(--text-secondary)",
                    cursor: "pointer",
                    whiteSpace: "nowrap",
                  }}
                >
                  <Icon size={14} />
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Tab Content */}
          <div style={{ padding: "24px" }}>
            {loading ? (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "center", padding: "36px 0", color: "var(--text-muted)", gap: "8px", fontSize: "13px" }}>
                <RefreshCw size={16} className="animate-spin" /> Loading past results...
              </div>
            ) : fetchError ? (
              <p style={{ fontSize: "13px", color: "var(--text-secondary)", padding: "16px 0" }}>
                Past linked-post accuracy data is not available right now.
              </p>
            ) : (
              <>
                {activeTab === "presenter" && (
                  <div>
                    <p style={{ fontSize: "13px", color: "var(--text-secondary)", marginBottom: "14px" }}>
                      Videos with a familiar presenter get a narrower view range; a new presenter widens the range to reflect extra uncertainty.
                    </p>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "14px" }}>
                      {[
                        { key: "established", label: "Familiar presenter", color: "var(--pass)" },
                        { key: "new_presenter", label: "New presenter", color: "var(--recommended)" },
                      ].map(({ key, label, color }) => {
                        const row = breakdown.by_presenter_tier?.[key] || { count: 0, mape: null };
                        return (
                          <div key={key} style={{ padding: "16px", borderRadius: "10px", background: "rgba(0, 0, 0, 0.25)", border: "1px solid var(--border-subtle)" }}>
                            <span style={{ fontSize: "13px", fontWeight: "700", color: "#fff", display: "block", marginBottom: "4px" }}>{label}</span>
                            <span style={{ fontSize: "18px", fontWeight: "800", color }}>
                              {row.mape != null ? `Off by ~${row.mape}%` : "No linked posts yet"}
                            </span>
                            <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "6px" }}>
                              Across all linked posts: <strong style={{ color: "#fff" }}>{row.count}</strong>
                            </p>
                          </div>
                        );
                      })}
                    </div>
                    <details data-testid="tab-details-presenter" style={{ marginTop: "14px", fontSize: "12px", color: "var(--text-muted)" }}>
                      <summary style={{ cursor: "pointer", fontWeight: "700", color: "var(--text-secondary)" }}>Show details</summary>
                      <p style={{ marginTop: "8px", lineHeight: 1.5 }}>
                        Established talent uses a 0.80× spread multiplier; new or unmatched presenters use a 1.45× spread multiplier. The midpoint is unchanged.
                      </p>
                    </details>
                  </div>
                )}

                {activeTab === "novelty" && (
                  <div>
                    <p style={{ fontSize: "13px", color: "var(--text-secondary)", marginBottom: "14px" }}>
                      When a video closely repeats a recent post, the forecast lowers the expected views to account for audience fatigue.
                    </p>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "14px" }}>
                      {[
                        { key: "LOW", label: "Low overlap", color: "var(--pass)" },
                        { key: "MODERATE", label: "Moderate overlap", color: "var(--recommended)" },
                        { key: "HIGH", label: "High overlap", color: "var(--must-fix)" },
                      ].map(({ key, label, color }) => {
                        const item = breakdown.by_novelty_risk?.[key] || { count: 0, mape: null };
                        return (
                          <div key={key} style={{ padding: "16px", borderRadius: "10px", background: "rgba(0, 0, 0, 0.25)", border: "1px solid var(--border-subtle)" }}>
                            <span style={{ fontSize: "13px", fontWeight: "700", color: "#fff", display: "block", marginBottom: "4px" }}>{label}</span>
                            <span style={{ fontSize: "18px", fontWeight: "800", color }}>
                              {item.mape != null ? `Off by ~${item.mape}%` : "No linked posts yet"}
                            </span>
                            <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "6px" }}>
                              Across all linked posts: <strong style={{ color: "#fff" }}>{item.count}</strong>
                            </p>
                          </div>
                        );
                      })}
                    </div>
                    <details data-testid="tab-details-novelty" style={{ marginTop: "14px", fontSize: "12px", color: "var(--text-muted)" }}>
                      <summary style={{ cursor: "pointer", fontWeight: "700", color: "var(--text-secondary)" }}>Show details</summary>
                      <p style={{ marginTop: "8px", lineHeight: 1.5 }}>
                        High repetition applies a 22% reduction, moderate overlap applies a 10% reduction, and low overlap applies 0%.
                      </p>
                    </details>
                  </div>
                )}

                {activeTab === "format" && (
                  <div>
                    <p style={{ fontSize: "13px", color: "var(--text-secondary)", marginBottom: "14px" }}>
                      Each video is compared against recent posts in the same format (such as product videos or tutorials) whenever enough examples exist.
                    </p>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "14px" }}>
                      {Object.entries(breakdown.by_format || {}).map(([fmt, val]) => (
                        <div key={fmt} style={{ padding: "16px", borderRadius: "10px", background: "rgba(0, 0, 0, 0.25)", border: "1px solid var(--border-subtle)" }}>
                          <span style={{ fontSize: "13px", fontWeight: "700", color: "#fff", display: "block", marginBottom: "4px", textTransform: "capitalize" }}>
                            {fmt.replace(/_/g, " ")}
                          </span>
                          <span style={{ fontSize: "18px", fontWeight: "800", color: "var(--pass)" }}>
                            {val.mape != null ? `Off by ~${val.mape}%` : "No linked posts yet"}
                          </span>
                          <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "6px" }}>
                            Across all linked posts: <strong style={{ color: "#fff" }}>{val.count}</strong>
                          </p>
                        </div>
                      ))}
                      {Object.keys(breakdown.by_format || {}).length === 0 && (
                        <p style={{ fontSize: "12px", color: "var(--text-muted)", gridColumn: "1 / -1", padding: "12px 0" }}>
                          No format-specific linked post results yet.
                        </p>
                      )}
                    </div>
                    <details data-testid="tab-details-format" style={{ marginTop: "14px", fontSize: "12px", color: "var(--text-muted)" }}>
                      <summary style={{ cursor: "pointer", fontWeight: "700", color: "var(--text-secondary)" }}>Show details</summary>
                      <p style={{ marginTop: "8px", lineHeight: 1.5 }}>
                        Pool lookup cascades from same category and format, to same format, to all posts on the platform (minimum 10 real posts).
                      </p>
                    </details>
                  </div>
                )}

                {activeTab === "timing" && (
                  <div>
                    <p style={{ fontSize: "13px", color: "var(--text-secondary)", marginBottom: "14px" }}>
                      Posting during stronger historical day-and-hour slots nudges the estimate slightly upward; slower slots nudge it slightly downward.
                    </p>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "14px" }}>
                      {[
                        { key: "peak", label: "Strong posting slot" },
                        { key: "baseline", label: "Average posting slot" },
                        { key: "off_peak", label: "Slower posting slot" },
                      ].map(({ key, label }) => {
                        const item = breakdown.by_timing_fit?.[key] || { count: 0, mape: null };
                        return (
                          <div key={key} style={{ padding: "16px", borderRadius: "10px", background: "rgba(0, 0, 0, 0.25)", border: "1px solid var(--border-subtle)" }}>
                            <span style={{ fontSize: "13px", fontWeight: "700", color: "#fff", display: "block", marginBottom: "4px" }}>{label}</span>
                            <span style={{ fontSize: "18px", fontWeight: "800", color: "var(--accent-cyan)" }}>
                              {item.mape != null ? `Off by ~${item.mape}%` : "No linked posts yet"}
                            </span>
                            <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "6px" }}>
                              Across all linked posts: <strong style={{ color: "#fff" }}>{item.count}</strong>
                            </p>
                          </div>
                        );
                      })}
                    </div>
                    <details data-testid="tab-details-timing" style={{ marginTop: "14px", fontSize: "12px", color: "var(--text-muted)" }}>
                      <summary style={{ cursor: "pointer", fontWeight: "700", color: "var(--text-secondary)" }}>Show details</summary>
                      <p style={{ marginTop: "8px", lineHeight: 1.5 }}>
                        Peak Window (&gt;1.05 score), Baseline Window (0.95–1.05 score), Off-Peak Window (&lt;0.95 score). Bounded between 0.90 and 1.10 from buckets with at least 5 posts.
                      </p>
                    </details>
                  </div>
                )}

                {activeTab === "platform" && (
                  <div>
                    <p style={{ fontSize: "13px", color: "var(--text-secondary)", marginBottom: "14px" }}>
                      Each platform is forecast separately using its own comparison pool and posting-time history.
                    </p>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(165px, 1fr))", gap: "14px" }}>
                      {platformRows.map((row) => (
                        <div
                          key={row.id}
                          data-testid={`modal-platform-row-${row.id}`}
                          style={{ padding: "16px", borderRadius: "10px", background: "rgba(0, 0, 0, 0.25)", border: "1px solid var(--border-subtle)" }}
                        >
                          <span style={{ fontSize: "13px", fontWeight: "700", color: "#fff", display: "block", marginBottom: "4px" }}>
                            {row.label}
                          </span>
                          <span style={{ fontSize: "18px", fontWeight: "800", color: "var(--pass)" }}>
                            {row.mape != null ? `Off by ~${row.mape}%` : "No linked posts yet"}
                          </span>
                          <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "6px" }}>
                            Across all linked posts: <strong style={{ color: "#fff" }}>{row.count}</strong>
                          </p>
                        </div>
                      ))}
                    </div>
                    <details data-testid="tab-details-platform" style={{ marginTop: "14px", fontSize: "12px", color: "var(--text-muted)" }}>
                      <summary style={{ cursor: "pointer", fontWeight: "700", color: "var(--text-secondary)" }}>Show details</summary>
                      <p style={{ marginTop: "8px", lineHeight: 1.5 }}>
                        Automatic 24h / 72h / 7d / 30d checkpoint tracking currently runs for TikTok and Instagram; Facebook and YouTube links are saved without automatic tracking.
                      </p>
                    </details>
                  </div>
                )}

                {activeTab === "calibration" && (
                  <div>
                    <p style={{ fontSize: "13px", color: "var(--text-secondary)", marginBottom: "14px" }}>
                      Once enough linked posts finish tracking, past over- or under-estimates gently nudge future forecasts up or down.
                    </p>
                    {(!data?.calibrationFactors || data.calibrationFactors.length === 0) ? (
                      <p style={{ fontSize: "13px", color: "var(--text-muted)", padding: "12px 0" }}>
                        No past-result adjustments are active yet.
                      </p>
                    ) : (
                      <div style={{ overflowX: "auto", borderRadius: "10px", border: "1px solid var(--border-subtle)", background: "rgba(0, 0, 0, 0.2)" }}>
                        <table style={{ width: "100%", borderCollapse: "collapse", textAlign: "left", fontSize: "12px" }}>
                          <thead>
                            <tr style={{ background: "rgba(0, 0, 0, 0.35)", color: "var(--text-muted)", fontSize: "11px", fontWeight: "700", borderBottom: "1px solid var(--border-subtle)" }}>
                              <th style={{ padding: "10px 14px" }}>Platform</th>
                              <th style={{ padding: "10px 14px" }}>Format</th>
                              <th style={{ padding: "10px 14px" }}>Category</th>
                              <th style={{ padding: "10px 14px", textAlign: "right" }}>Adjustment</th>
                              <th style={{ padding: "10px 14px", textAlign: "right" }}>Linked posts</th>
                              <th style={{ padding: "10px 14px", textAlign: "right" }}>Avg error</th>
                            </tr>
                          </thead>
                          <tbody>
                            {data.calibrationFactors.map((row) => (
                              <tr key={row.id} style={{ borderBottom: "1px solid rgba(255, 255, 255, 0.04)" }}>
                                <td style={{ padding: "10px 14px", fontWeight: "700", color: "#fff" }}>{formatPlatformDisplayName(row.platform)}</td>
                                <td style={{ padding: "10px 14px", color: "var(--text-secondary)" }}>
                                  {row.content_type === "__ALL__" ? "All formats" : (row.content_type || "\u2014")}
                                </td>
                                <td style={{ padding: "10px 14px", color: "var(--text-secondary)" }}>
                                  {row.product_category === "__ALL__" ? "All categories" : (row.product_category || "\u2014")}
                                </td>
                                <td style={{ padding: "10px 14px", textAlign: "right", fontWeight: "700", color: "var(--accent-cyan)" }}>
                                  {formatCalibrationAdjustment(row.calibration_factor).label}
                                </td>
                                <td style={{ padding: "10px 14px", textAlign: "right", color: "#fff" }}>{row.sample_count}</td>
                                <td style={{ padding: "10px 14px", textAlign: "right", fontWeight: "600", color: "var(--pass)" }}>
                                  {row.mean_absolute_percentage_error !== null && row.mean_absolute_percentage_error !== undefined
                                    ? `${Number(row.mean_absolute_percentage_error).toFixed(1)}%`
                                    : "not available"}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    <details data-testid="tab-details-calibration" style={{ marginTop: "14px", fontSize: "12px", color: "var(--text-muted)" }}>
                      <summary style={{ cursor: "pointer", fontWeight: "700", color: "var(--text-secondary)" }}>Show details</summary>
                      <p style={{ marginTop: "8px", lineHeight: 1.5 }}>
                        Stored in prediction_calibration with a 3-tier cascade requiring at least 5 evaluated linked posts. Discrete adjustments are +12% (1.12×) when underpredicting by &gt;35%, -12% (0.88×) when overpredicting by &gt;35%, else 1.00×.
                      </p>
                    </details>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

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
import { formatUtcBucketToSriLanka } from "@/lib/timingBucket";
import {
  FORECAST_PLATFORM_LIST,
  formatCalibrationAdjustment,
  formatPlatformDisplayName,
  formatRepetitionRisk,
  formatUsedPoolTier,
} from "../analyzer/analyzerHelpers";

function modalPillStyle(tone) {
  if (tone === "green") return { background: "rgba(16, 185, 129, 0.15)", border: "1px solid rgba(16, 185, 129, 0.35)", color: "#6ee7b7" };
  if (tone === "amber") return { background: "rgba(245, 158, 11, 0.15)", border: "1px solid rgba(245, 158, 11, 0.35)", color: "#fcd34d" };
  if (tone === "red") return { background: "rgba(239, 68, 68, 0.15)", border: "1px solid rgba(239, 68, 68, 0.35)", color: "#fca5a5" };
  if (tone === "info") return { background: "rgba(6, 182, 212, 0.15)", border: "1px solid rgba(6, 182, 212, 0.35)", color: "#67e8f9" };
  return { background: "rgba(148, 163, 184, 0.12)", border: "1px solid rgba(148, 163, 184, 0.3)", color: "var(--text-secondary)" };
}

function formatMetricValue(val, fallback = "not available") {
  return val !== null && val !== undefined && val !== "" ? val : fallback;
}

const NO_LINKED_POSTS_LINE = "No linked posts yet. Link a published post from an Analyzer report to start measuring accuracy.";

function ThisVideoBox({ label, value, detail }) {
  return (
    <div
      data-testid="modal-tab-this-video"
      style={{
        padding: "14px 16px",
        borderRadius: "10px",
        background: "rgba(6, 182, 212, 0.08)",
        border: "1px solid rgba(6, 182, 212, 0.25)",
        marginBottom: "14px",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "10px", flexWrap: "wrap" }}>
        <span style={{ fontSize: "11px", fontWeight: "700", color: "var(--accent-cyan)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
          This video — {label}
        </span>
        <span data-testid="modal-tab-this-video-value" style={{ fontSize: "14px", fontWeight: "800", color: "#fff" }}>
          {value}
        </span>
      </div>
      {detail && (
        <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "4px", lineHeight: 1.45 }}>
          {detail}
        </p>
      )}
    </div>
  );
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
  const selectedPlatformKey = String(platform || prediction?.platform || "").toLowerCase();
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
  const noveltyPenaltyLabel = prediction?.noveltyRisk === "HIGH"
    ? "-22% midpoint reduction"
    : prediction?.noveltyRisk === "MODERATE"
      ? "-10% midpoint reduction"
      : prediction?.noveltyRisk === "LOW"
        ? "0% reduction"
        : null;
  const hasTiming = Boolean(
    prediction
    && prediction.timingScore !== null
    && prediction.timingScore !== undefined
    && Number.isFinite(Number(prediction.timingScore)),
  );
  const timingBucketLk = prediction?.timingFit?.bucket
    ? (formatUtcBucketToSriLanka(prediction.timingFit.bucket) || prediction.timingFit.bucket)
    : null;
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
        }}
      >
        {/* Header */}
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
                <span style={{ fontSize: "10px", color: "var(--text-muted)", fontWeight: "700", display: "block", marginBottom: "4px" }}>Overlap adjustment</span>
                <span
                  data-testid="modal-factor-novelty"
                  style={repetition ? {
                    ...modalPillStyle(repetition.label === "High" ? "red" : repetition.label === "Moderate" ? "amber" : repetition.label === "Low" ? "green" : "neutral"),
                    display: "inline-block", padding: "2px 8px", borderRadius: "999px", fontSize: "11px", fontWeight: "700",
                  } : { color: "var(--text-muted)", fontWeight: "600" }}
                >
                  {formatMetricValue(repetition?.label)}
                </span>
              </div>
              <div style={{ padding: "10px 12px", borderRadius: "8px", background: "rgba(0,0,0,0.25)", border: "1px solid var(--border-subtle)" }}>
                <span style={{ fontSize: "10px", color: "var(--text-muted)", fontWeight: "700", display: "block", marginBottom: "4px" }}>Posting time score</span>
                <span data-testid="modal-factor-timing" style={{ color: "#fff", fontWeight: "600" }}>
                  {hasTiming ? Number(prediction.timingScore).toFixed(2) : "not available"}
                </span>
              </div>
              <div style={{ padding: "10px 12px", borderRadius: "8px", background: "rgba(0,0,0,0.25)", border: "1px solid var(--border-subtle)" }}>
                <span style={{ fontSize: "10px", color: "var(--text-muted)", fontWeight: "700", display: "block", marginBottom: "4px" }}>Past-result adjustment</span>
                <span
                  data-testid="modal-factor-calibration"
                  style={calDisplay ? {
                    ...modalPillStyle(Math.abs(Number(prediction.calibrationFactor) - 1.0) < 0.001 ? "neutral" : "info"),
                    display: "inline-block", padding: "2px 8px", borderRadius: "999px", fontSize: "11px", fontWeight: "700",
                  } : { color: "var(--text-muted)", fontWeight: "600" }}
                >
                  {formatMetricValue(calDisplay?.label)}
                </span>
              </div>
            </div>
          </div>

          {/* Global History Section */}
          <div
            data-testid="modal-global-history"
            style={{
              padding: "14px 24px",
              borderBottom: "1px solid var(--border-subtle)",
              background: "rgba(0, 0, 0, 0.15)",
            }}
          >
            {hasGlobalSamples ? (
              <>
                <div style={{ fontSize: "11px", fontWeight: "800", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px", marginBottom: "10px" }}>
                  Across all linked posts
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "12px" }}>
                  <div style={{ padding: "12px", borderRadius: "10px", background: "rgba(0, 0, 0, 0.25)", border: "1px solid var(--border-subtle)" }}>
                    <span style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", display: "block" }}>Average accuracy</span>
                    <span style={{ fontSize: "16px", fontWeight: "800", color: "#fff", marginTop: "4px", display: "block" }}>{accuracyReading.label}</span>
                    <span style={{ fontSize: "11px", color: "var(--text-secondary)", display: "block", marginTop: "2px" }}>{accuracyReading.detail}</span>
                  </div>
                  <div style={{ padding: "12px", borderRadius: "10px", background: "rgba(0, 0, 0, 0.25)", border: "1px solid var(--border-subtle)" }}>
                    <span style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", display: "block" }}>Linked posts measured</span>
                    <span style={{ fontSize: "20px", fontWeight: "800", color: "var(--accent-cyan)", marginTop: "4px", display: "block" }}>{totalSamples.toLocaleString()}</span>
                  </div>
                  <div style={{ padding: "12px", borderRadius: "10px", background: "rgba(0, 0, 0, 0.25)", border: "1px solid var(--border-subtle)" }}>
                    <span style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", display: "block" }}>Active adjustment rules</span>
                    <span style={{ fontSize: "20px", fontWeight: "800", color: "var(--pass)", marginTop: "4px", display: "block" }}>{data?.calibrationFactors ? data.calibrationFactors.length : 0}</span>
                  </div>
                </div>
              </>
            ) : (
              <p data-testid="modal-no-linked-posts" style={{ fontSize: "12px", color: "var(--text-muted)", margin: 0 }}>
                <strong style={{ color: "var(--text-secondary)" }}>Across all linked posts:</strong> {NO_LINKED_POSTS_LINE}
              </p>
            )}
          </div>

          {/* Tab Navigation */}
          <div
            role="tablist"
            style={{
              display: "flex",
              padding: "0 24px",
              gap: "4px",
              borderBottom: "1px solid var(--border-subtle)",
              background: "rgba(0, 0, 0, 0.2)",
              overflowX: "auto",
            }}
          >
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  data-testid={`diagnostics-tab-${tab.id}`}
                  onClick={() => setActiveTab(tab.id)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "6px",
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
          <div style={{ padding: "20px 24px" }}>
            {loading ? (
              <div style={{ display: "flex", alignItems: "center", justifyContent: "center", padding: "36px 0", color: "var(--text-muted)", gap: "8px", fontSize: "13px" }}>
                <RefreshCw size={16} className="animate-spin" /> Loading past results...
              </div>
            ) : fetchError ? (
              <p style={{ fontSize: "13px", color: "var(--text-secondary)", padding: "12px 0" }}>
                Past linked-post accuracy data is not available right now.
              </p>
            ) : (
              <>
                {activeTab === "presenter" && (
                  <div>
                    <ThisVideoBox
                      label="Presenter spread"
                      value={hasSpread ? `${prediction.isNewPresenter ? "New presenter" : "Established"} (${Number(prediction.presenterSpreadMultiplier).toFixed(2)}×)` : "not available"}
                      detail="Videos with a familiar presenter get a narrower view range; a new presenter widens the range without changing the midpoint."
                    />
                    <div data-testid="modal-thresholds-presenter" style={{ fontSize: "12px", color: "var(--text-muted)", marginBottom: "14px", lineHeight: 1.55 }}>
                      <strong style={{ color: "var(--text-secondary)" }}>Rules used:</strong> Familiar presenter narrows spread (0.80×); voiceover / product-only is neutral (1.00×); new presenter widens spread (1.45×). Midpoint is unchanged.
                    </div>
                    <div style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase", marginBottom: "8px" }}>
                      Accuracy so far
                    </div>
                    {!hasGlobalSamples ? (
                      <p style={{ fontSize: "12px", color: "var(--text-muted)" }}>{NO_LINKED_POSTS_LINE}</p>
                    ) : (
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "12px" }}>
                        {[
                          { key: "established", label: "Familiar presenter" },
                          { key: "new_presenter", label: "New presenter" },
                        ].map(({ key, label }) => {
                          const row = breakdown.by_presenter_tier?.[key] || { count: 0, mape: null };
                          return (
                            <div key={key} style={{ padding: "12px", borderRadius: "8px", background: "rgba(0,0,0,0.25)", border: "1px solid var(--border-subtle)" }}>
                              <span style={{ fontSize: "12px", fontWeight: "700", color: "#fff", display: "block" }}>{label}</span>
                              <span style={{ fontSize: "15px", fontWeight: "800", color: "var(--accent-cyan)" }}>
                                {row.mape != null ? `Off by ~${row.mape}%` : "No linked posts yet"}
                              </span>
                              <span style={{ fontSize: "11px", color: "var(--text-muted)", display: "block" }}>{row.count} linked posts</span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {activeTab === "novelty" && (
                  <div>
                    <ThisVideoBox
                      label="Overlap with recent posts"
                      value={repetition ? `${repetition.label}${noveltyPenaltyLabel ? ` (${noveltyPenaltyLabel})` : ""}` : "not available"}
                      detail={repetition ? repetition.detail : "Overlap against recent posts was not recorded for this forecast."}
                    />
                    <div data-testid="modal-thresholds-novelty" style={{ fontSize: "12px", color: "var(--text-muted)", marginBottom: "14px", lineHeight: 1.55 }}>
                      <strong style={{ color: "var(--text-secondary)" }}>Rules used:</strong> Low overlap applies no reduction (1.00×); Moderate overlap reduces midpoint by 10% (0.90×); High overlap reduces midpoint by 22% (0.78×).
                    </div>
                    <div style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase", marginBottom: "8px" }}>
                      Accuracy so far
                    </div>
                    {!hasGlobalSamples ? (
                      <p style={{ fontSize: "12px", color: "var(--text-muted)" }}>{NO_LINKED_POSTS_LINE}</p>
                    ) : (
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "12px" }}>
                        {[
                          { key: "fresh", label: "Fresh topic (Low)" },
                          { key: "moderate_overlap", label: "Some overlap (Moderate)" },
                          { key: "repetitive", label: "Very similar (High)" },
                        ].map(({ key, label }) => {
                          const row = breakdown.by_novelty?.[key] || { count: 0, mape: null };
                          return (
                            <div key={key} style={{ padding: "12px", borderRadius: "8px", background: "rgba(0,0,0,0.25)", border: "1px solid var(--border-subtle)" }}>
                              <span style={{ fontSize: "12px", fontWeight: "700", color: "#fff", display: "block" }}>{label}</span>
                              <span style={{ fontSize: "15px", fontWeight: "800", color: "var(--accent-cyan)" }}>
                                {row.mape != null ? `Off by ~${row.mape}%` : "No linked posts yet"}
                              </span>
                              <span style={{ fontSize: "11px", color: "var(--text-muted)", display: "block" }}>{row.count} linked posts</span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {activeTab === "format" && (
                  <div>
                    <ThisVideoBox
                      label="Format & comparison group"
                      value={hasPool ? `${poolSize} posts (${poolTier})` : "not available"}
                      detail={`Video format: ${formatMetricValue(prediction?.contentType)} · Category: ${formatMetricValue(prediction?.productCategory)}.`}
                    />
                    <div data-testid="modal-thresholds-format" style={{ fontSize: "12px", color: "var(--text-muted)", marginBottom: "14px", lineHeight: 1.55 }}>
                      <strong style={{ color: "var(--text-secondary)" }}>Rules used:</strong> Own posts are used first when at least 10 match; otherwise competitor posts are used, cascading from same category &amp; format → same format → all posts on platform.
                    </div>
                    <div style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase", marginBottom: "8px" }}>
                      Accuracy so far
                    </div>
                    {!hasGlobalSamples ? (
                      <p style={{ fontSize: "12px", color: "var(--text-muted)" }}>{NO_LINKED_POSTS_LINE}</p>
                    ) : (
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "12px" }}>
                        {Object.entries(breakdown.by_format || {}).map(([key, row]) => (
                          <div key={key} style={{ padding: "12px", borderRadius: "8px", background: "rgba(0,0,0,0.25)", border: "1px solid var(--border-subtle)" }}>
                            <span style={{ fontSize: "12px", fontWeight: "700", color: "#fff", display: "block", textTransform: "capitalize" }}>{key.replace(/_/g, " ")}</span>
                            <span style={{ fontSize: "15px", fontWeight: "800", color: "var(--accent-cyan)" }}>
                              {row.mape != null ? `Off by ~${row.mape}%` : "No linked posts yet"}
                            </span>
                            <span style={{ fontSize: "11px", color: "var(--text-muted)", display: "block" }}>{row.count} linked posts</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {activeTab === "timing" && (
                  <div>
                    <ThisVideoBox
                      label="Posting time score"
                      value={hasTiming ? `${Number(prediction.timingScore).toFixed(2)}×` : "not available"}
                      detail={timingBucketLk
                        ? `Window evaluated: ${timingBucketLk}.`
                        : "No day/hour bucket with at least 5 real posts was available, so timing stayed neutral (1.00×)."}
                    />
                    <div data-testid="modal-thresholds-timing" style={{ fontSize: "12px", color: "var(--text-muted)", marginBottom: "14px", lineHeight: 1.55 }}>
                      <strong style={{ color: "var(--text-secondary)" }}>Rules used:</strong> Peak window (&gt;1.05), Baseline window (0.95–1.05), Off-peak (&lt;0.95). Bounded between 0.90× and 1.10× using percentile rank across buckets with at least 5 posts.
                    </div>
                    <div style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase", marginBottom: "8px" }}>
                      Accuracy so far
                    </div>
                    {!hasGlobalSamples ? (
                      <p style={{ fontSize: "12px", color: "var(--text-muted)" }}>{NO_LINKED_POSTS_LINE}</p>
                    ) : (
                      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "12px" }}>
                        {[
                          { key: "peak", label: "Peak window" },
                          { key: "baseline", label: "Baseline window" },
                          { key: "off_peak", label: "Off-peak window" },
                        ].map(({ key, label }) => {
                          const row = breakdown.by_timing?.[key] || { count: 0, mape: null };
                          return (
                            <div key={key} style={{ padding: "12px", borderRadius: "8px", background: "rgba(0,0,0,0.25)", border: "1px solid var(--border-subtle)" }}>
                              <span style={{ fontSize: "12px", fontWeight: "700", color: "#fff", display: "block" }}>{label}</span>
                              <span style={{ fontSize: "15px", fontWeight: "800", color: "var(--accent-cyan)" }}>
                                {row.mape != null ? `Off by ~${row.mape}%` : "No linked posts yet"}
                              </span>
                              <span style={{ fontSize: "11px", color: "var(--text-muted)", display: "block" }}>{row.count} linked posts</span>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {activeTab === "platform" && (
                  <div>
                    <ThisVideoBox
                      label={`Platform (${selectedPlatformName})`}
                      value={hasPool ? `${poolSize} posts in pool` : "not available"}
                      detail={selectedPlatformKey === "facebook" || selectedPlatformKey === "youtube"
                        ? `${selectedPlatformName} forecasts use real historical posts; automatic 24h–30d tracking is not enabled yet.`
                        : `${selectedPlatformName} forecasts use real historical posts and support automatic 24h / 72h / 7d / 30d checkpoint tracking.`}
                    />
                    <div style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase", marginBottom: "8px" }}>
                      Accuracy so far (all platforms)
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(165px, 1fr))", gap: "10px" }}>
                      {platformRows.map((row) => (
                        <div
                          key={row.id}
                          data-testid={`modal-platform-row-${row.id}`}
                          style={{ padding: "12px", borderRadius: "8px", background: "rgba(0, 0, 0, 0.25)", border: "1px solid var(--border-subtle)" }}
                        >
                          <span style={{ fontSize: "12px", fontWeight: "700", color: "#fff", display: "block", marginBottom: "3px" }}>
                            {row.label}
                          </span>
                          <span style={{ fontSize: "14px", fontWeight: "800", color: row.mape != null ? "var(--pass)" : "var(--text-muted)" }}>
                            {row.mape != null ? `Off by ~${row.mape}%` : "No linked posts yet"}
                          </span>
                          <p style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "4px" }}>
                            {row.count} linked posts
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {activeTab === "calibration" && (
                  <div>
                    <ThisVideoBox
                      label="Past-result adjustment"
                      value={formatMetricValue(calDisplay?.label)}
                      detail={calDisplay?.detail || "No past-result adjustment recorded for this forecast."}
                    />
                    <div data-testid="modal-thresholds-calibration" style={{ fontSize: "12px", color: "var(--text-muted)", marginBottom: "14px", lineHeight: 1.55 }}>
                      <strong style={{ color: "var(--text-secondary)" }}>Rules used:</strong> Calibration starts once at least 5 linked posts finish 7-day tracking on a platform/format, gently nudging future midpoints up or down (bounded 0.70× to 1.30×).
                    </div>
                    <div style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase", marginBottom: "8px" }}>
                      Accuracy so far
                    </div>
                    {(!data?.calibrationFactors || data.calibrationFactors.length === 0) ? (
                      <p style={{ fontSize: "12px", color: "var(--text-muted)" }}>{NO_LINKED_POSTS_LINE}</p>
                    ) : (
                      <div style={{ overflowX: "auto", borderRadius: "10px", border: "1px solid var(--border-subtle)", background: "rgba(0, 0, 0, 0.2)" }}>
                        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px", textAlign: "left" }}>
                          <thead>
                            <tr style={{ borderBottom: "1px solid var(--border-subtle)", color: "var(--text-muted)" }}>
                              <th style={{ padding: "8px 12px" }}>Platform</th>
                              <th style={{ padding: "8px 12px" }}>Format</th>
                              <th style={{ padding: "8px 12px" }}>Adjustment</th>
                              <th style={{ padding: "8px 12px" }}>Linked posts</th>
                            </tr>
                          </thead>
                          <tbody>
                            {data.calibrationFactors.map((cf, i) => (
                              <tr key={i} style={{ borderBottom: "1px solid rgba(255,255,255,0.05)" }}>
                                <td style={{ padding: "8px 12px", fontWeight: "700", color: "#fff" }}>{formatPlatformDisplayName(cf.platform)}</td>
                                <td style={{ padding: "8px 12px", color: "var(--text-secondary)" }}>{cf.content_type}</td>
                                <td style={{ padding: "8px 12px", fontWeight: "700", color: "var(--accent-cyan)" }}>{formatCalibrationAdjustment(cf.calibration_factor).label}</td>
                                <td style={{ padding: "8px 12px", color: "var(--text-secondary)" }}>{cf.sample_count}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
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

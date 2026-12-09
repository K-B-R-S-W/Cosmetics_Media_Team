"use client";

import { useState, useEffect } from "react";
import {
  X,
  Layers,
  Activity,
  User,
  Sparkles,
  Clock,
  Smartphone,
  ShieldCheck,
  RefreshCw,
  BarChart3,
} from "lucide-react";

export default function DiagnosticBreakdownModal({ isOpen = false, onClose = () => {} }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [activeTab, setActiveTab] = useState("presenter");

  const fetchData = async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/prediction/calibration");
      const json = await res.json();
      if (json.success) {
        setData(json);
      }
    } catch (err) {
      console.error("Failed to load calibration diagnostics:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      fetchData();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const breakdown = data?.breakdown || {};

  const tabs = [
    { id: "presenter", label: "Presenter Tier", icon: User },
    { id: "novelty", label: "Novelty Risk", icon: Sparkles },
    { id: "format", label: "Format / Type", icon: Layers },
    { id: "timing", label: "Timing Fit", icon: Clock },
    { id: "platform", label: "Platform", icon: Smartphone },
    { id: "calibration", label: "Calibration Cascade", icon: ShieldCheck },
  ];

  return (
    <div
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
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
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
              }}
            >
              <BarChart3 size={20} />
            </div>
            <div>
              <h2 style={{ fontSize: "16px", fontWeight: "800", color: "#fff", letterSpacing: "-0.3px" }}>
                Prediction Accuracy & 5-Way Diagnostic Breakdown
              </h2>
              <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "2px" }}>
                Live Mean Absolute Percentage Error (MAPE) segmented across model dimensions
              </p>
            </div>
          </div>
          <button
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
              transition: "all var(--duration-fast) var(--ease-out)",
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Top 3 Metric Cards */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(3, 1fr)",
            gap: "14px",
            padding: "20px 24px",
            borderBottom: "1px solid var(--border-subtle)",
            background: "rgba(0, 0, 0, 0.15)",
          }}
        >
          <div
            style={{
              padding: "16px",
              borderRadius: "12px",
              background: "rgba(0, 0, 0, 0.25)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <span style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", display: "block", textTransform: "uppercase", letterSpacing: "0.5px" }}>
              Global System MAPE
            </span>
            <span style={{ fontSize: "24px", fontWeight: "800", color: "#fff", marginTop: "4px", display: "block" }}>
              {data?.overallMape != null ? `${data.overallMape}%` : "--"}
            </span>
            <span style={{ fontSize: "11px", color: "var(--text-secondary)", display: "block", marginTop: "2px" }}>
              Across all checkpoints
            </span>
          </div>

          <div
            style={{
              padding: "16px",
              borderRadius: "12px",
              background: "rgba(0, 0, 0, 0.25)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <span style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", display: "block", textTransform: "uppercase", letterSpacing: "0.5px" }}>
              Evaluated Actual Samples
            </span>
            <span style={{ fontSize: "24px", fontWeight: "800", color: "var(--accent-cyan)", marginTop: "4px", display: "block" }}>
              {data?.totalSamples !== undefined ? data.totalSamples.toLocaleString() : "--"}
            </span>
            <span style={{ fontSize: "11px", color: "var(--text-secondary)", display: "block", marginTop: "2px" }}>
              Posts with verified actuals
            </span>
          </div>

          <div
            style={{
              padding: "16px",
              borderRadius: "12px",
              background: "rgba(0, 0, 0, 0.25)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            <span style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", display: "block", textTransform: "uppercase", letterSpacing: "0.5px" }}>
              Active Calibration Tiers
            </span>
            <span style={{ fontSize: "24px", fontWeight: "800", color: "var(--pass)", marginTop: "4px", display: "block" }}>
              {data?.calibrationFactors ? data.calibrationFactors.length : "--"}
            </span>
            <span style={{ fontSize: "11px", color: "var(--text-secondary)", display: "block", marginTop: "2px" }}>
              3-tier cascade rules
            </span>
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
                  transition: "all var(--duration-fast) var(--ease-out)",
                }}
              >
                <Icon size={14} />
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Tab Content */}
        <div style={{ padding: "24px", overflowY: "auto", flex: 1 }}>
          {loading ? (
            <div style={{ display: "flex", alignItems: "center", justifyContent: "center", padding: "48px 0", color: "var(--text-muted)", gap: "8px", fontSize: "13px" }}>
              <RefreshCw size={16} className="animate-spin" /> Loading diagnostic metrics...
            </div>
          ) : (
            <>
              {/* Tab 1: Presenter Tier */}
              {activeTab === "presenter" && (
                <div>
                  <h4 style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.8px", marginBottom: "14px" }}>
                    Presenter Tier Diagnostic Breakdown
                  </h4>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: "14px" }}>
                    <div
                      style={{
                        padding: "18px",
                        borderRadius: "12px",
                        background: "rgba(0, 0, 0, 0.25)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      <span style={{ fontSize: "13px", fontWeight: "700", color: "#fff", display: "block", marginBottom: "4px" }}>
                        Established Talent
                      </span>
                      <span style={{ fontSize: "22px", fontWeight: "800", color: "var(--pass)" }}>
                        {breakdown.by_presenter_tier?.established?.mape != null ? `${breakdown.by_presenter_tier.established.mape}% MAPE` : "--"}
                      </span>
                      <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "10px" }}>
                        Sample Count: <strong style={{ color: "#fff" }}>{breakdown.by_presenter_tier?.established?.count ?? 0}</strong>
                      </p>
                      <p style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "4px", lineHeight: "1.4" }}>
                        High confidence with tighter prediction spread (0.8x multiplier).
                      </p>
                    </div>

                    <div
                      style={{
                        padding: "18px",
                        borderRadius: "12px",
                        background: "rgba(0, 0, 0, 0.25)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      <span style={{ fontSize: "13px", fontWeight: "700", color: "#fff", display: "block", marginBottom: "4px" }}>
                        New / Unvetted Presenter
                      </span>
                      <span style={{ fontSize: "22px", fontWeight: "800", color: "var(--recommended)" }}>
                        {breakdown.by_presenter_tier?.new_presenter?.mape != null ? `${breakdown.by_presenter_tier.new_presenter.mape}% MAPE` : "--"}
                      </span>
                      <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "10px" }}>
                        Sample Count: <strong style={{ color: "#fff" }}>{breakdown.by_presenter_tier?.new_presenter?.count ?? 0}</strong>
                      </p>
                      <p style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "4px", lineHeight: "1.4" }}>
                        Expanded spread multiplier (1.45x) absorbs cold-start variance.
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {/* Tab 2: Novelty Risk */}
              {activeTab === "novelty" && (
                <div>
                  <h4 style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.8px", marginBottom: "14px" }}>
                    Novelty Risk Diagnostic Breakdown
                  </h4>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "14px" }}>
                    {["LOW", "MODERATE", "HIGH"].map((risk) => {
                      const item = breakdown.by_novelty_risk?.[risk] || { count: 0, mape: null };
                      const riskColor = risk === "HIGH" ? "var(--must-fix)" : risk === "MODERATE" ? "var(--recommended)" : "var(--pass)";
                      return (
                        <div
                          key={risk}
                          style={{
                            padding: "18px",
                            borderRadius: "12px",
                            background: "rgba(0, 0, 0, 0.25)",
                            border: "1px solid var(--border-subtle)",
                          }}
                        >
                          <span style={{ fontSize: "13px", fontWeight: "700", color: "#fff", display: "block", marginBottom: "4px" }}>
                            {risk} Repetition Risk
                          </span>
                          <span style={{ fontSize: "22px", fontWeight: "800", color: riskColor }}>
                            {item.mape != null ? `${item.mape}% MAPE` : "--"}
                          </span>
                          <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "10px" }}>
                            Samples: <strong style={{ color: "#fff" }}>{item.count}</strong>
                          </p>
                          <p style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "4px", lineHeight: "1.4" }}>
                            {risk === "HIGH" ? "22% repetition penalty applied" : risk === "MODERATE" ? "10% repetition penalty" : "No novelty penalty"}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Tab 3: Format */}
              {activeTab === "format" && (
                <div>
                  <h4 style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.8px", marginBottom: "14px" }}>
                    Content Format Diagnostic Breakdown
                  </h4>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "14px" }}>
                    {Object.entries(breakdown.by_format || {}).map(([fmt, val]) => (
                      <div
                        key={fmt}
                        style={{
                          padding: "18px",
                          borderRadius: "12px",
                          background: "rgba(0, 0, 0, 0.25)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        <span style={{ fontSize: "13px", fontWeight: "700", color: "#fff", textTransform: "uppercase", display: "block", marginBottom: "4px" }}>
                          {fmt}
                        </span>
                        <span style={{ fontSize: "22px", fontWeight: "800", color: "var(--pass)" }}>
                          {val.mape != null ? `${val.mape}% MAPE` : "--"}
                        </span>
                        <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "10px" }}>
                          Sample Count: <strong style={{ color: "#fff" }}>{val.count}</strong>
                        </p>
                      </div>
                    ))}
                    {Object.keys(breakdown.by_format || {}).length === 0 && (
                      <p style={{ fontSize: "12px", color: "var(--text-muted)", gridColumn: "1 / -1", padding: "20px 0" }}>
                        No format-specific actuals evaluated yet.
                      </p>
                    )}
                  </div>
                </div>
              )}

              {/* Tab 4: Timing Fit */}
              {activeTab === "timing" && (
                <div>
                  <h4 style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.8px", marginBottom: "14px" }}>
                    Timing Fit Diagnostic Breakdown
                  </h4>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "14px" }}>
                    {[
                      { key: "peak", label: "Peak Window (>1.05 score)" },
                      { key: "baseline", label: "Baseline Window (0.95–1.05 score)" },
                      { key: "off_peak", label: "Off-Peak Window (<0.95 score)" },
                    ].map(({ key, label }) => {
                      const item = breakdown.by_timing_fit?.[key] || { count: 0, mape: null };
                      return (
                        <div
                          key={key}
                          style={{
                            padding: "18px",
                            borderRadius: "12px",
                            background: "rgba(0, 0, 0, 0.25)",
                            border: "1px solid var(--border-subtle)",
                          }}
                        >
                          <span style={{ fontSize: "13px", fontWeight: "700", color: "#fff", display: "block", marginBottom: "4px" }}>
                            {label}
                          </span>
                          <span style={{ fontSize: "22px", fontWeight: "800", color: "var(--accent-cyan)" }}>
                            {item.mape != null ? `${item.mape}% MAPE` : "--"}
                          </span>
                          <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "10px" }}>
                            Samples: <strong style={{ color: "#fff" }}>{item.count}</strong>
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Tab 5: Platform */}
              {activeTab === "platform" && (
                <div>
                  <h4 style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.8px", marginBottom: "14px" }}>
                    Platform Diagnostic Breakdown
                  </h4>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "14px" }}>
                    {Object.entries(breakdown.by_platform || {}).map(([plat, val]) => (
                      <div
                        key={plat}
                        style={{
                          padding: "18px",
                          borderRadius: "12px",
                          background: "rgba(0, 0, 0, 0.25)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      >
                        <span style={{ fontSize: "13px", fontWeight: "700", color: "#fff", textTransform: "uppercase", display: "block", marginBottom: "4px" }}>
                          {plat}
                        </span>
                        <span style={{ fontSize: "22px", fontWeight: "800", color: "var(--pass)" }}>
                          {val.mape != null ? `${val.mape}% MAPE` : "--"}
                        </span>
                        <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "10px" }}>
                          Samples: <strong style={{ color: "#fff" }}>{val.count}</strong>
                        </p>
                      </div>
                    ))}
                    {Object.keys(breakdown.by_platform || {}).length === 0 && (
                      <p style={{ fontSize: "12px", color: "var(--text-muted)", gridColumn: "1 / -1", padding: "20px 0" }}>
                        No platform-specific actuals evaluated yet.
                      </p>
                    )}
                  </div>
                </div>
              )}

              {/* Tab 6: Calibration Cascade Reference Table */}
              {activeTab === "calibration" && (
                <div>
                  <h4 style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.8px", marginBottom: "14px" }}>
                    Stored Calibration Cascade Table (`prediction_calibration`)
                  </h4>
                  <div style={{ overflowX: "auto", borderRadius: "10px", border: "1px solid var(--border-subtle)", background: "rgba(0, 0, 0, 0.2)" }}>
                    <table style={{ width: "100%", borderCollapse: "collapse", textAlign: "left", fontSize: "12px" }}>
                      <thead>
                        <tr style={{ background: "rgba(0, 0, 0, 0.35)", color: "var(--text-muted)", fontSize: "11px", fontWeight: "700", textTransform: "uppercase", letterSpacing: "0.5px", borderBottom: "1px solid var(--border-subtle)" }}>
                          <th style={{ padding: "12px 16px" }}>Platform</th>
                          <th style={{ padding: "12px 16px" }}>Content Type</th>
                          <th style={{ padding: "12px 16px" }}>Product Category</th>
                          <th style={{ padding: "12px 16px", textAlign: "right" }}>Calibration Factor</th>
                          <th style={{ padding: "12px 16px", textAlign: "right" }}>Sample Count</th>
                          <th style={{ padding: "12px 16px", textAlign: "right" }}>MAPE</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(data?.calibrationFactors || []).map((row) => (
                          <tr key={row.id} className="list-item-hover" style={{ borderBottom: "1px solid rgba(255, 255, 255, 0.04)" }}>
                            <td style={{ padding: "12px 16px", fontWeight: "700", color: "#fff", textTransform: "uppercase" }}>{row.platform}</td>
                            <td style={{ padding: "12px 16px", color: "var(--text-secondary)" }}>
                              {row.content_type === "__ALL__" ? (
                                <span style={{ color: "var(--text-muted)", fontStyle: "italic" }}>All Formats (Tier 3)</span>
                              ) : (
                                row.content_type || "\u2014"
                              )}
                            </td>
                            <td style={{ padding: "12px 16px", color: "var(--text-secondary)" }}>
                              {row.product_category === "__ALL__" ? (
                                <span style={{ color: "var(--text-muted)", fontStyle: "italic" }}>All Categories (Tier 2/3)</span>
                              ) : (
                                row.product_category
                              )}
                            </td>
                            <td style={{ padding: "12px 16px", textAlign: "right", fontFamily: "var(--font-mono)", fontWeight: "700", color: "var(--accent-cyan)" }}>
                              {Number(row.calibration_factor).toFixed(3)}x
                            </td>
                            <td style={{ padding: "12px 16px", textAlign: "right", color: "#fff" }}>{row.sample_count}</td>
                            <td style={{ padding: "12px 16px", textAlign: "right", fontWeight: "600", color: "var(--pass)" }}>
                              {row.mean_absolute_percentage_error !== null && row.mean_absolute_percentage_error !== undefined
                                ? `${Number(row.mean_absolute_percentage_error).toFixed(1)}%`
                                : "--"}
                            </td>
                          </tr>
                        ))}
                        {(!data?.calibrationFactors || data.calibrationFactors.length === 0) && (
                          <tr>
                            <td colSpan={6} style={{ padding: "24px", textAlign: "center", color: "var(--text-muted)" }}>
                              No calibration factors stored yet (default 1.000x multiplier active).
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Modal Footer */}
        <div
          style={{
            padding: "14px 24px",
            borderTop: "1px solid var(--border-subtle)",
            background: "rgba(0, 0, 0, 0.25)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            fontSize: "12px",
            color: "var(--text-muted)",
          }}
        >
          <span>Single gating threshold: ≥5 evaluated actuals required per cascade tier.</span>
          <button
            onClick={onClose}
            style={{
              padding: "8px 18px",
              borderRadius: "8px",
              background: "rgba(255, 255, 255, 0.08)",
              border: "1px solid var(--border-subtle)",
              color: "#fff",
              fontSize: "12px",
              fontWeight: "600",
              cursor: "pointer",
              transition: "all var(--duration-fast) var(--ease-out)",
            }}
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

"use client";

import { useState, useEffect } from "react";
import { 
  Film, AlertTriangle, Users, 
  CheckCircle2, ArrowUpRight, Clock, BarChart4, Inbox, FileText, Check, XCircle,
  Sliders, Eye, Info
} from "lucide-react";
import Link from "next/link";
import DiagnosticBreakdownModal from "./components/DiagnosticBreakdownModal";
import { verdictDisplay, verdictTone } from "@/lib/reportMapping";

export default function DashboardPage() {
  const [loading, setLoading] = useState(true);
  const [showDiagnosticModal, setShowDiagnosticModal] = useState(false);
  const [data, setData] = useState({
    videosAnalyzed: 0,
    mustFixRate: "0.0%",
    avgQcScore: "--",
    calibrationMape: "--",
    presenters: [],
    recentReports: []
  });

  const fetchDashboardData = async () => {
    try {
      const res = await fetch("/api/dashboard");
      if (res.ok) {
        const json = await res.json();
        setData(json);
      }
    } catch (e) {
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDashboardData();
    const interval = setInterval(() => {
      fetchDashboardData();
    }, 8000);
    return () => clearInterval(interval);
  }, []);

  const stats = [
    { 
      label: "VIDEOS ANALYZED", 
      val: data.videosAnalyzed.toString(), 
      sub: data.videosAnalyzed === 0 ? "No uploads yet" : `${data.videosAnalyzed} reels processed`, 
      icon: Film, 
      color: "var(--accent-pink)" 
    },
    { 
      label: "CRITICAL FIX RATE", 
      val: data.mustFixRate || "0.0%", 
      sub: data.videosAnalyzed === 0 ? "No critical issues" : "Share of critical issues", 
      icon: AlertTriangle, 
      color: "var(--must-fix)" 
    },
    { 
      label: "AVG QC SCORE", 
      val: data.avgQcScore || "--", 
      sub: data.avgQcScore === "--" ? "Awaiting first review" : "Average quality score", 
      icon: CheckCircle2, 
      color: "var(--pass)" 
    },
    { 
      label: "FORECAST ACCURACY", 
      val: data.calibrationMape || "--", 
      sub: data.calibrationMape === "--" ? "Awaiting post actuals" : "Prediction accuracy score", 
      icon: BarChart4, 
      color: "var(--strategic)" 
    },
  ];

  return (
    <div>
      {/* Header */}
      <div style={{ marginBottom: "32px", display: "flex", justifyContent: "space-between", alignItems: "flex-end" }}>
        <div>
          <h1 style={{ fontSize: "28px", fontWeight: "800", letterSpacing: "-0.5px" }}>Content Intelligence Dashboard</h1>
          <p style={{ color: "var(--text-secondary)", fontSize: "14px", marginTop: "4px" }}>
            Production health, prediction accuracy calibration, and creator talent intelligence.
          </p>
        </div>
        <Link 
          href="/analyzer"
          style={{
            background: "linear-gradient(135deg, #f43f5e, #e11d48)", color: "#fff",
            padding: "10px 20px", borderRadius: "10px", textDecoration: "none",
            fontWeight: "700", fontSize: "13px", display: "flex", alignItems: "center", gap: "8px",
            boxShadow: "0 4px 14px rgba(244, 63, 94, 0.35)"
          }}
        >
          <span>Analyze Video</span>
          <ArrowUpRight size={16} />
        </Link>
      </div>

      {/* KPI Cards */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "16px", marginBottom: "32px" }}>
        {stats.map(s => {
          const Icon = s.icon;
          return (
            <div key={s.label} className="glass-panel" style={{ padding: "22px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)" }}>{s.label}</span>
                <Icon size={18} color={s.color} />
              </div>
              <p style={{ fontSize: "28px", fontWeight: "800", marginTop: "8px" }}>{s.val}</p>
              <span style={{ fontSize: "12px", color: "var(--text-secondary)", fontWeight: "500" }}>{s.sub}</span>
            </div>
          );
        })}
      </div>

      {/* Grid: Talent Leaderboard & Prediction Calibration */}
      <div style={{ display: "grid", gridTemplateColumns: "1.2fr 0.8fr", gap: "24px", marginBottom: "32px" }}>
        {/* Talent Performance */}
        <div className="glass-panel" style={{ padding: "24px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "18px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <Users size={18} color="var(--accent-purple)" />
              <h3 style={{ fontSize: "16px", fontWeight: "700" }}>Presenter & Talent Leaderboard</h3>
            </div>
            <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>Performance by Creator Signature</span>
          </div>

          {!data.presenters || data.presenters.length === 0 ? (
            <div style={{
              padding: "48px 24px", textAlign: "center", borderRadius: "10px",
              background: "rgba(0,0,0,0.18)", border: "1px dashed var(--border-subtle)"
            }}>
              <Inbox size={32} color="var(--text-muted)" style={{ margin: "0 auto 10px" }} />
              <p style={{ fontSize: "14px", fontWeight: "600", color: "#fff" }}>No creator profiles detected yet</p>
              <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "4px" }}>
                Upload and analyze video reels to automatically track creator performance and viewer retention.
              </p>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
              {data.presenters.map((p, idx) => (
                <div 
                  key={idx} 
                  className="list-item-hover"
                  style={{
                    display: "flex", justifyContent: "space-between", alignItems: "center",
                    padding: "12px 16px", borderRadius: "8px", background: "rgba(255,255,255,0.03)",
                    border: "1px solid var(--border-subtle)"
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                    <div style={{
                      width: "28px", height: "28px", borderRadius: "50%",
                      background: "rgba(168, 85, 247, 0.2)", border: "1px solid var(--accent-purple)",
                      display: "flex", alignItems: "center", justifyContent: "center",
                      fontSize: "12px", fontWeight: "700", color: "#fff"
                    }}>
                      {idx + 1}
                    </div>
                    <div>
                      <p style={{ fontSize: "13px", fontWeight: "700", color: "#fff" }}>{p.name}</p>
                      <p style={{ fontSize: "11px", color: "var(--text-muted)" }}>Creator Signature</p>
                    </div>
                  </div>
                  <div style={{ textAlign: "right" }}>
                    <p style={{ fontSize: "13px", fontWeight: "700", color: "#fff" }}>{p.count} reels</p>
                    <p style={{ fontSize: "11px", color: "var(--pass)" }}>Tracked production reels</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Prediction Calibration Accuracy Chart */}
        <div className="glass-panel" style={{ padding: "24px", display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "18px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <BarChart4 size={18} color="var(--accent-cyan)" />
                <h3 style={{ fontSize: "16px", fontWeight: "700" }}>Forecast Calibration</h3>
              </div>
              <button
                onClick={() => setShowDiagnosticModal(true)}
                style={{
                  fontSize: "11px", fontWeight: "700", color: "var(--accent-cyan)",
                  background: "rgba(6, 182, 212, 0.1)", border: "1px solid rgba(6, 182, 212, 0.2)",
                  padding: "4px 10px", borderRadius: "6px", cursor: "pointer", display: "flex", alignItems: "center", gap: "4px"
                }}
              >
                <Eye size={12} /> 5-Way Breakdown
              </button>
            </div>

            <p style={{ fontSize: "13px", color: "var(--text-secondary)", lineHeight: 1.5 }}>
              Comparing predicted engagement ranges against real post performance across 24h, 72h, 7d, and 30d checkpoints.
            </p>

            <div style={{
              marginTop: "20px", padding: "28px 20px", textAlign: "center", borderRadius: "10px",
              background: "rgba(0,0,0,0.18)", border: "1px dashed var(--border-subtle)"
            }}>
              <Clock size={28} color="var(--text-muted)" style={{ margin: "0 auto 10px" }} />
              <p style={{ fontSize: "14px", fontWeight: "700", color: "#fff" }}>
                {data.calibrationMape === "--" ? "Awaiting Post Actuals" : `Current Accuracy: ${data.calibrationMape} MAPE`}
              </p>
              <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "4px" }}>
                Multiplicative 3-tier cascade dynamically scales forecasting precision.
              </p>
            </div>
          </div>

          <button
            onClick={() => setShowDiagnosticModal(true)}
            style={{
              marginTop: "16px", width: "100%", padding: "10px", borderRadius: "8px",
              background: "rgba(255,255,255,0.04)", border: "1px solid var(--border-subtle)",
              color: "#fff", fontSize: "12px", fontWeight: "600", cursor: "pointer",
              display: "flex", alignItems: "center", justifyContent: "center", gap: "6px"
            }}
          >
            <Sliders size={14} /> Open Accuracy Diagnostics
          </button>
        </div>
      </div>

      {/* Recent Video Reports Strip */}
      <div className="glass-panel" style={{ padding: "24px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "18px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <FileText size={18} color="var(--accent-pink)" />
            <h3 style={{ fontSize: "16px", fontWeight: "700" }}>Recent Video Quality Reports</h3>
          </div>
          <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>Latest Completed Reviews</span>
        </div>

        {!data.recentReports || data.recentReports.length === 0 ? (
          <div style={{
            padding: "36px 20px", textAlign: "center", borderRadius: "10px",
            background: "rgba(0,0,0,0.18)", border: "1px dashed var(--border-subtle)"
          }}>
            <Inbox size={28} color="var(--text-muted)" style={{ margin: "0 auto 8px" }} />
            <p style={{ fontSize: "13px", fontWeight: "600", color: "#fff" }}>No analyzed videos yet</p>
            <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "4px" }}>
              Run your first video review in the Video Analyzer to see quality scores and improvement breakdowns here.
            </p>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            {data.recentReports.map((report) => {
              // P5 ISSUES fix: the stored verdict through the one shared helper
              // (READY / STRATEGIC_REVIEW / NEEDS_FIXES; anything else is neutral).
              const verdictView = verdictDisplay(report.verdict);
              const verdictColors = verdictTone(verdictView.tone);
              return (
              <div
                key={report.id}
                className="list-item-hover"
                style={{
                  display: "flex", justifyContent: "space-between", alignItems: "center",
                  padding: "12px 18px", borderRadius: "8px", background: "rgba(255,255,255,0.02)",
                  border: "1px solid var(--border-subtle)"
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                  <div style={{
                    width: "32px", height: "32px", borderRadius: "8px",
                    background: verdictColors.background,
                    display: "flex", alignItems: "center", justifyContent: "center"
                  }}>
                    {verdictView.tone === "pass" ? <Check size={18} color={verdictColors.color} />
                      : verdictView.tone === "warn" ? <AlertTriangle size={18} color={verdictColors.color} />
                      : verdictView.tone === "fail" ? <XCircle size={18} color={verdictColors.color} />
                      : <Info size={18} color={verdictColors.color} />}
                  </div>
                  <div>
                    <p style={{ fontSize: "14px", fontWeight: "700", color: "#fff" }}>{report.filename}</p>
                    <p style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                      ID: {report.videoId ? String(report.videoId).slice(0, 8) : "Unknown"} • {report.date ? new Date(report.date).toLocaleDateString() : "Recent"}
                    </p>
                  </div>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
                  <div style={{ textAlign: "right" }}>
                    <span style={{
                      fontSize: "11px", fontWeight: "700",
                      padding: "4px 8px", borderRadius: "6px",
                      background: verdictColors.background,
                      color: verdictColors.color,
                      border: `1px solid ${verdictColors.border}`
                    }}>
                      {verdictView.label}
                    </span>
                  </div>
                  <div style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
                    <span style={{ color: report.mustFix > 0 ? "var(--must-fix)" : "inherit", fontWeight: "600" }}>{report.mustFix} Must-Fix</span>
                    {" • "}
                    <span>{report.recommended} Recommended</span>
                  </div>
                </div>
              </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 5-Way Diagnostic Breakdown Modal */}
      <DiagnosticBreakdownModal
        isOpen={showDiagnosticModal}
        onClose={() => setShowDiagnosticModal(false)}
      />
    </div>
  );
}

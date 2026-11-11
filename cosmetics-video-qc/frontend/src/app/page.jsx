"use client";

import { useState, useEffect } from "react";
import { 
  Film, AlertTriangle, Users, 
  CheckCircle2, ArrowUpRight, Clock, BarChart4, Inbox, FileText, Check, XCircle,
  Sliders, Eye, Info
} from "lucide-react";
import Link from "next/link";
import DiagnosticBreakdownModal from "./components/DiagnosticBreakdownModal";
import LeaderboardCard from "./components/LeaderboardCard";
import { formatCompact } from "@/lib/leaderboard";
import GrowthTracker from "./components/GrowthTracker";
import { verdictDisplay, verdictTone } from "@/lib/reportMapping";

function median(values) {
  const clean = (values || []).filter((value) => Number.isFinite(Number(value))).map(Number).sort((a, b) => a - b);
  if (!clean.length) return null;
  const mid = Math.floor(clean.length / 2);
  return clean.length % 2 ? clean[mid] : (clean[mid - 1] + clean[mid]) / 2;
}

function WhereWeStand({ rows = [] }) {
  const own = (rows || []).find((row) => row.isOwn);
  if (!own) {
    return (
      <div data-testid="where-we-stand-empty" style={{ marginTop: "16px", padding: "16px", borderRadius: "10px", background: "rgba(0,0,0,0.18)", border: "1px dashed var(--border-subtle)" }}>
        <p style={{ fontSize: "12px", color: "var(--text-secondary)" }}>Add our brands in Settings &gt; Our brands to see where we stand.</p>
      </div>
    );
  }
  const others = (rows || []).filter((row) => !row.isOwn);
  const rank = rows.findIndex((row) => row.isOwn) + 1;
  const medianPosts = median(others.map((row) => row.postsPerWeek));
  const medianEngagement = median(others.map((row) => row.engagementPerView));
  const gap = (ours, theirs, suffix) => (ours === null || ours === undefined || theirs === null || theirs === undefined
    ? "--"
    : `${ours >= theirs ? "+" : ""}${(ours - theirs).toFixed(suffix === "%" ? 4 : 1)}${suffix}`);
  const top = (own.topReels || []).slice(0, 3);
  return (
    <div data-testid="where-we-stand" style={{ marginTop: "16px", padding: "14px", borderRadius: "10px", background: "rgba(0,0,0,0.18)", border: "1px solid var(--border-subtle)" }}>
      <p style={{ fontSize: "11px", fontWeight: "800", textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--text-secondary)", marginBottom: "10px" }}>Where we stand</p>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 140px), 1fr))", gap: "12px", fontSize: "12px" }}>
        <div><span style={{ color: "var(--text-muted)", fontSize: "11px" }}>Rank by followers</span><strong style={{ display: "block", color: "#fff", fontSize: "16px" }}>#{rank}</strong></div>
        <div><span style={{ color: "var(--text-muted)", fontSize: "11px" }}>Posts / week vs median</span><strong style={{ display: "block", color: "#fff", fontSize: "16px" }}>{gap(own.postsPerWeek, medianPosts, "")}</strong></div>
        <div><span style={{ color: "var(--text-muted)", fontSize: "11px" }}>Engagement / view vs median</span><strong style={{ display: "block", color: "#fff", fontSize: "16px" }}>{gap((own.engagementPerView ?? 0) * 100, (medianEngagement ?? 0) * 100, "%").replace(/(\\.\\d{2})\\d+%/, "$1%")}</strong></div>
      </div>
      {top.length > 0 && (
        <div style={{ marginTop: "10px" }} data-testid="where-we-stand-top-posts">
          <p style={{ fontSize: "11px", color: "var(--text-muted)", marginBottom: "4px" }}>Top posts (30 days)</p>
          {top.map((post) => (
            <a key={post.url} href={post.url} target="_blank" rel="noreferrer" style={{ display: "flex", justifyContent: "space-between", gap: "10px", fontSize: "11px", color: "var(--text-secondary)", padding: "3px 0" }}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{post.caption || "Post"}</span>
              <span style={{ color: "#fff", whiteSpace: "nowrap" }}>{formatCompact(post.views)} views</span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

export default function DashboardPage() {
  const [loading, setLoading] = useState(true);
  const [showDiagnosticModal, setShowDiagnosticModal] = useState(false);
  const [data, setData] = useState({
    videosAnalyzed: 0,
    mustFixRate: "0.0%",
    avgQcScore: "--",
    calibrationMape: "--",
    presenters: [],
    leaderboard: { rows: [], total: 0, accounts: 0, metric: "followers" },
    asOf: null,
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
      // P13: this number is passCount / totalReports, so it is labelled for what it is.
      label: "QC PASS RATE", 
      val: data.avgQcScore || "--", 
      sub: data.avgQcScore === "--" ? "Awaiting first review" : "Reports with a PASS verdict", 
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
        {/* P13: the talent board ranks ACCOUNTS, built from public post counts. */}
        <LeaderboardCard leaderboard={data.leaderboard} asOf={data.asOf} />

        {/* Prediction Calibration Accuracy + Post Growth */}
        <div className="glass-panel" style={{ padding: "24px", display: "flex", flexDirection: "column", justifyContent: "space-between" }} data-testid="forecast-card">
          <div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "18px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <BarChart4 size={18} color="var(--accent-cyan)" />
                <h3 style={{ fontSize: "16px", fontWeight: "700" }}>Forecast Calibration</h3>
              </div>
              {data.calibrationMape !== "--" && <button
                onClick={() => setShowDiagnosticModal(true)}
                style={{
                  fontSize: "11px", fontWeight: "700", color: "var(--accent-cyan)",
                  background: "rgba(6, 182, 212, 0.1)", border: "1px solid rgba(6, 182, 212, 0.2)",
                  padding: "4px 10px", borderRadius: "6px", cursor: "pointer", display: "flex", alignItems: "center", gap: "4px"
                }}
              >
                <Eye size={12} /> 5-Way Breakdown
              </button>}
            </div>

            <p style={{ fontSize: "13px", color: "var(--text-secondary)", lineHeight: 1.5 }}>
              Comparing predicted engagement ranges against real post performance across 24h, 72h, 7d, and 30d checkpoints.
            </p>

            {data.calibrationMape === "--" ? (
              // P13: no actuals yet, so the dead box is replaced by real post growth.
              <>
                <WhereWeStand rows={data.leaderboard?.rows || []} />
                <GrowthTracker meta={{ asOf: data.asOf }} onOpenDiagnostics={() => setShowDiagnosticModal(true)} />
              </>
            ) : (
              <div style={{
                marginTop: "20px", padding: "22px 20px", textAlign: "center", borderRadius: "10px",
                background: "rgba(0,0,0,0.18)", border: "1px solid var(--border-subtle)"
              }}>
                <p style={{ fontSize: "20px", fontWeight: "800", color: "#fff" }}>{data.calibrationMape} MAPE</p>
                <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "4px" }}>
                  Measured on {data.actualsCount} analyzed video{data.actualsCount === 1 ? "" : "s"} with actual views.
                </p>
              </div>
            )}
          </div>

          {data.calibrationMape !== "--" && (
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
          )}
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

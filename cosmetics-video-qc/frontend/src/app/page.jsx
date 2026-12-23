"use client";

import { useState, useEffect, useRef } from "react";
import { 
  Film, AlertTriangle, Users, 
  CheckCircle2, ArrowUpRight, Clock, BarChart4, Inbox, FileText, Check, XCircle,
  Sliders, Eye, Info, Target, TrendingUp, CircleHelp, AlertCircle
} from "lucide-react";
import Link from "next/link";
import DiagnosticBreakdownModal from "./components/DiagnosticBreakdownModal";
import LeaderboardCard from "./components/LeaderboardCard";
import ProductIntelDashboardSection from "./components/ProductIntelDashboardSection";
import { formatCompact } from "@/lib/leaderboard";
import { fetchJson } from "@/lib/sessionFetch";
import GrowthTracker from "./components/GrowthTracker";
import PageStatus from "./components/PageStatus";
import SocialReportButton from "./components/SocialReportDialog";
import { verdictDisplay, verdictTone, deriveVerdict } from "@/lib/reportMapping";
import { displayReportFilename } from "@/lib/reportFilename";
import { useAccess } from "./components/AccessContext";
import { can } from "@/lib/access";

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
    : `${ours >= theirs ? "+" : ""}${(ours - theirs).toFixed(suffix === "%" ? 2 : 1)}${suffix}`);
  const top = (own.topReels || []).slice(0, 3);
  return (
    <div data-testid="where-we-stand" style={{ marginTop: "16px", padding: "14px", borderRadius: "10px", background: "rgba(0,0,0,0.18)", border: "1px solid var(--border-subtle)" }}>
      <p style={{ fontSize: "11px", fontWeight: "800", textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--text-secondary)", marginBottom: "10px" }}>Where we stand</p>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 140px), 1fr))", gap: "12px", fontSize: "12px" }}>
        <div><span style={{ color: "var(--text-muted)", fontSize: "11px" }}>Rank by followers</span><strong style={{ display: "block", color: "#fff", fontSize: "16px" }}>#{rank}</strong></div>
        <div><span style={{ color: "var(--text-muted)", fontSize: "11px" }}>Posts/week gap</span><strong style={{ display: "block", color: "#fff", fontSize: "16px" }}>{gap(own.postsPerWeek, medianPosts, "")}</strong></div>
        <div><span style={{ color: "var(--text-muted)", fontSize: "11px" }}>Engagement/view gap</span><strong style={{ display: "block", color: "#fff", fontSize: "16px" }}>{gap((own.engagementPerView ?? 0) * 100, (medianEngagement ?? 0) * 100, "%")}</strong></div>
      </div>
      {top.length > 0 && (
        <div style={{ marginTop: "10px" }} data-testid="where-we-stand-top-posts">
          <p style={{ fontSize: "11px", color: "var(--text-muted)", marginBottom: "4px" }}>Top posts (30 days)</p>
          {top.map((post, index) => (
            <a
              key={post.url}
              className="dash-toppost"
              href={post.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`${post.caption || "Post"}, ${formatCompact(post.views)} views, opens in a new tab`}
            >
              <span className="dash-toppost-rank" aria-hidden="true">{index + 1}</span>
              <span className="dash-toppost-caption" title={post.caption || "Post"}>{post.caption || "Post"}</span>
              <span className="dash-toppost-views">{formatCompact(post.views)} views</span>
              <ArrowUpRight className="dash-toppost-icon" size={12} aria-hidden="true" />
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

export default function DashboardPage() {
  const access = useAccess();
  if (!can(access, "dashboard_marketing")) return <ProductDashboard />;
  return (
    <FullDashboard
      showProductIntel={can(access, "dashboard_product")}
      canOpenReports={can(access, "analyzer")}
    />
  );
}

function ProductDashboard() {
  return (
    <div>
      <div style={{ marginBottom: "32px" }}>
        <h1 style={{ fontSize: "28px", fontWeight: "800", letterSpacing: "-0.5px" }}>Product Intelligence Dashboard</h1>
        <p style={{ color: "var(--text-secondary)", fontSize: "14px", marginTop: "4px" }}>
          Tracked products, store prices and recent price changes.
        </p>
      </div>
      <ProductIntelDashboardSection />
    </div>
  );
}

function FullDashboard({ showProductIntel, canOpenReports }) {
  const [loading, setLoading] = useState(true);
  const [showDiagnosticModal, setShowDiagnosticModal] = useState(false);
  const [dashboardError, setDashboardError] = useState(null);
  // RUN 11 / F-06: one redirect per page load, and polling stops once it happens.
  const redirectingRef = useRef(false);
  const [data, setData] = useState({
    videosAnalyzed: 0,
    mustFixRate: "0.0%",
    avgQcScore: "--",
    calibrationMape: "--",
    linkedCount: 0,
    checkpointCount: 0,
    presenters: [],
    leaderboard: { rows: [], total: 0, accounts: 0, metric: "followers" },
    asOf: null,
    recentReports: []
  });

  const fetchDashboardData = async () => {
    try {
      // RUN 11 / F-06: a 401 means the session expired. Leave for /login instead of
      // showing the API's "Authentication required" as if it were a data error.
      const { ok, data: json, unauthorized } = await fetchJson("/api/dashboard", {
        redirect: (path) => {
          if (redirectingRef.current) return;
          redirectingRef.current = true;
          window.location.assign(path);
        },
      });
      if (unauthorized) return;
      // The failure payload still carries the fallback layout, so render it
      // behind an explicit banner instead of presenting it as live data.
      setData((current) => ({ ...current, ...json }));
      if (ok) {
        setDashboardError(null);
      } else {
        setDashboardError({
          message: json.error || "Dashboard data is unavailable",
          requestId: json.requestId || null,
        });
      }
    } catch (err) {
      setDashboardError({ message: "Dashboard data is unavailable", requestId: null });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchDashboardData();
    const interval = setInterval(() => {
      // F-06: stop polling the moment the session is known to be gone.
      if (redirectingRef.current) return;
      fetchDashboardData();
    }, 8000);
    return () => clearInterval(interval);
  }, []);

  const stats = [
    { 
      label: "VIDEOS ANALYZED", 
      val: dashboardError ? "--" : String(data.videosAnalyzed ?? 0), 
      sub: dashboardError ? "Data unavailable" : (data.videosAnalyzed ?? 0) === 0 ? "No uploads yet" : `${data.videosAnalyzed} reels processed`, 
      icon: Film, 
      color: "var(--accent-pink)" 
    },
    { 
      label: "CRITICAL FIX RATE", 
      val: dashboardError ? "--" : data.mustFixRate || "0.0%", 
      sub: dashboardError ? "Data unavailable" : data.videosAnalyzed === 0 ? "No critical issues" : "Share of critical issues", 
      icon: AlertTriangle, 
      color: "var(--must-fix)" 
    },
    { 
      // P13: this number is passCount / totalReports, so it is labelled for what it is.
      label: "QC PASS RATE", 
      val: data.avgQcScore || "--", 
      sub: dashboardError ? "Data unavailable" : data.avgQcScore === "--" ? "Awaiting first review" : "Reports with a PASS verdict", 
      icon: CheckCircle2, 
      color: "var(--pass)" 
    },
    { 
      label: "FORECAST ACCURACY", 
      val: data.calibrationMape || "--", 
      sub: dashboardError ? "Data unavailable" : data.calibrationMape === "--" ? "Awaiting post actuals" : "Prediction accuracy score", 
      icon: BarChart4, 
      color: "var(--strategic)" 
    },
  ];

  const hasCalibration = Boolean(data.calibrationMape) && data.calibrationMape !== "--";

  return (
    <div>
      {/* Header */}
      <div style={{ marginBottom: "32px", display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: "16px", flexWrap: "wrap" }}>
        <div>
          <h1 style={{ fontSize: "28px", fontWeight: "800", letterSpacing: "-0.5px" }}>Content Intelligence Dashboard</h1>
          <p style={{ color: "var(--text-secondary)", fontSize: "14px", marginTop: "4px" }}>
            Production health, prediction accuracy calibration, and creator talent intelligence.
          </p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
        <SocialReportButton variant="dashboard" />
        <Link 
          href="/analyzer"
          style={{
            background: "linear-gradient(135deg, var(--accent-fill), var(--accent-deep))", color: "#fff",
            padding: "10px 20px", borderRadius: "10px", textDecoration: "none",
            fontWeight: "700", fontSize: "13px", display: "flex", alignItems: "center", gap: "8px",
            boxShadow: "0 4px 14px rgba(var(--accent-rgb), 0.35)"
          }}
        >
          <span>Analyze Video</span>
          <ArrowUpRight size={16} />
        </Link>
        </div>
      </div>

      {/* RUN 15 / F2-12: one always-present polite status line. Derived only from
          state that changes on a real transition, so the 8 s poll stays silent. */}
      <PageStatus
        message={dashboardError ? "Dashboard data unavailable" : loading ? "Loading dashboard" : "Dashboard ready"}
      />
      {/* RUN 11 / F-12: an async failure is announced to assistive tech. */}
      {dashboardError && (
        <div
          data-testid="dashboard-error"
          role="alert"
          style={{
            display: "flex", alignItems: "center", gap: "10px", padding: "12px 18px", marginBottom: "24px",
            borderRadius: "10px", background: "rgba(239, 68, 68, 0.12)", border: "1px solid rgba(239, 68, 68, 0.35)",
            color: "#fca5a5", fontSize: "13px",
          }}
        >
          <AlertTriangle size={18} style={{ flexShrink: 0 }} />
          <span>
            {dashboardError.message}. Showing fallback layout, not live data
            {dashboardError.requestId ? ` (request ${dashboardError.requestId})` : ""}.
          </span>
        </div>
      )}

      {/* KPI Cards */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 210px), 1fr))", gap: "16px", marginBottom: "32px" }}>
        {stats.map(s => {
          const Icon = s.icon;
          return (
            <div key={s.label} className="glass-panel" data-testid="dashboard-stat" data-label={s.label} style={{ padding: "22px" }}>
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
      <div className="dashboard-split" style={{ marginBottom: "32px" }}>
        {/* P13: the talent board ranks ACCOUNTS, built from public post counts. */}
        <LeaderboardCard leaderboard={data.leaderboard} asOf={data.asOf} />

        {/* Prediction Calibration Accuracy + Post Growth */}
        <div
          className="glass-panel"
          style={{ padding: "24px", display: "flex", flexDirection: "column", gap: "16px", height: "100%", minWidth: 0 }}
          data-testid="forecast-card"
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px", flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "12px", minWidth: 0 }}>
              <span style={{
                width: "38px", height: "38px", borderRadius: "11px", flexShrink: 0,
                display: "inline-flex", alignItems: "center", justifyContent: "center",
                background: "linear-gradient(135deg, rgba(6,182,212,0.20), rgba(56,189,248,0.08))",
                border: "1px solid rgba(6,182,212,0.30)",
              }}>
                <BarChart4 size={19} color="#67e8f9" />
              </span>
              <div style={{ minWidth: 0 }}>
                <h3 style={{ fontSize: "16px", fontWeight: "800", color: "#fff", lineHeight: 1.2 }}>Forecast Calibration</h3>
                <p style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "2px" }}>
                  Predicted reach vs real post performance
                </p>
              </div>
            </div>
            <span style={{
              fontSize: "10px", fontWeight: "800", textTransform: "uppercase", letterSpacing: "0.05em",
              padding: "4px 9px", borderRadius: "999px", whiteSpace: "nowrap",
              color: hasCalibration ? "#34d399" : "#94a3b8",
              background: hasCalibration ? "rgba(16,185,129,0.10)" : "rgba(148,163,184,0.10)",
              border: `1px solid ${hasCalibration ? "rgba(16,185,129,0.35)" : "var(--border-subtle)"}`,
            }}>
              {hasCalibration ? "Calibrated" : "Awaiting actuals"}
            </span>
          </div>

          {!hasCalibration && (
            <div data-testid="calibration-empty" style={{
              display: "flex", flexDirection: "column", gap: "14px", padding: "16px",
              borderRadius: "12px", border: "1px dashed var(--border-subtle)",
              background: "linear-gradient(135deg, rgba(6,182,212,0.06), rgba(0,0,0,0.10))",
            }}>
              <div style={{ display: "flex", alignItems: "center", gap: "10px", minWidth: 0 }}>
                <span style={{
                  width: "32px", height: "32px", borderRadius: "10px", flexShrink: 0,
                  display: "inline-flex", alignItems: "center", justifyContent: "center",
                  background: "rgba(6,182,212,0.14)", border: "1px solid rgba(6,182,212,0.30)",
                }}>
                  <Target size={17} color="#67e8f9" />
                </span>
                <p style={{ fontSize: "14px", fontWeight: "800", color: "#fff", lineHeight: 1.3, minWidth: 0 }}>Forecast accuracy unlocks with post actuals</p>
              </div>
              <p style={{ fontSize: "12px", color: "var(--text-secondary)", lineHeight: 1.55, margin: 0 }}>
                Once analyzed videos have real 24h, 72h, 7d and 30d checkpoints, MAPE and the accuracy
                diagnostics appear here automatically.
              </p>
              <ul data-testid="calibration-progress" style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "8px" }}>
                {[
                  { label: "analyzed", value: data.videosAnalyzed ?? 0 },
                  { label: "linked to a post", value: data.linkedCount ?? 0 },
                  { label: "checkpoints", value: data.checkpointCount ?? 0 },
                ].map((step) => (
                  <li key={step.label} style={{ padding: "8px 6px", borderRadius: "10px", textAlign: "center", background: "rgba(0,0,0,0.22)", border: "1px solid var(--border-subtle)", minWidth: 0 }}>
                    <strong style={{ display: "block", fontSize: "18px", lineHeight: 1.1, color: "#fff", fontVariantNumeric: "tabular-nums" }}>{step.value}</strong>{" "}
                    <span style={{ display: "block", fontSize: "10px", marginTop: "3px", color: "var(--text-muted)", lineHeight: 1.25 }}>{step.label}</span>
                  </li>
                ))}
              </ul>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap", paddingTop: "12px", borderTop: "1px solid var(--border-subtle)" }}>
                <p style={{ fontSize: "11px", color: "var(--text-muted)", lineHeight: 1.45, margin: 0, flex: "1 1 160px", minWidth: 0 }}>
                  {(data.linkedCount ?? 0) === 0
                    ? "No video is linked to its published post yet."
                    : "The first accuracy appears after the first on-time checkpoint."}
                </p>
                <Link href="/analyzer" data-testid="calibration-link-cta" style={{
                  display: "inline-flex", alignItems: "center", gap: "5px", whiteSpace: "nowrap", textDecoration: "none",
                  fontSize: "11px", fontWeight: 700, color: "#a5f3fc", padding: "6px 11px", borderRadius: "8px",
                  background: "rgba(6,182,212,0.12)", border: "1px solid rgba(6,182,212,0.35)",
                }}>
                  Link a post in Analyzer <ArrowUpRight size={12} aria-hidden="true" />
                </Link>
              </div>
            </div>
          )}

          {hasCalibration && (
            <div style={{
              padding: "18px", borderRadius: "12px", textAlign: "center",
              background: "linear-gradient(135deg, rgba(6,182,212,0.10), rgba(0,0,0,0.16))",
              border: "1px solid rgba(6,182,212,0.22)",
            }}>
              <p style={{ fontSize: "10px", fontWeight: "800", letterSpacing: "0.08em", color: "#67e8f9", textTransform: "uppercase" }}>Forecast accuracy</p>
              <p style={{ fontSize: "30px", fontWeight: "800", color: "#fff", marginTop: "2px" }}>
                {data.calibrationMape}<span style={{ fontSize: "13px", fontWeight: "700", color: "var(--text-muted)", marginLeft: "5px" }}>MAPE</span>
              </p>
              <p style={{ fontSize: "11px", color: "var(--text-secondary)", marginTop: "2px" }}>
                Measured on {data.actualsCount ?? 0} analyzed video{(data.actualsCount ?? 0) === 1 ? "" : "s"} with actual views
              </p>
            </div>
          )}

          <WhereWeStand rows={data.leaderboard?.rows || []} />

          <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: "14px", marginTop: "2px" }}>
            <GrowthTracker meta={{ asOf: data.asOf }} onOpenDiagnostics={() => setShowDiagnosticModal(true)} />
          </div>

          {hasCalibration && (
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              <button
                onClick={() => setShowDiagnosticModal(true)}
                style={{
                  flex: "1 1 180px", padding: "10px 12px", borderRadius: "9px",
                  background: "rgba(6,182,212,0.10)", border: "1px solid rgba(6,182,212,0.30)",
                  color: "#a5f3fc", fontSize: "12px", fontWeight: "700", cursor: "pointer",
                  display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "6px",
                }}
              >
                <Eye size={14} /> 5-Way Breakdown
              </button>
              <button
                onClick={() => setShowDiagnosticModal(true)}
                style={{
                  flex: "1 1 180px", padding: "10px 12px", borderRadius: "9px",
                  background: "rgba(255,255,255,0.04)", border: "1px solid var(--border-subtle)",
                  color: "#fff", fontSize: "12px", fontWeight: "700", cursor: "pointer",
                  display: "inline-flex", alignItems: "center", justifyContent: "center", gap: "6px",
                }}
              >
                <Sliders size={14} /> Open Accuracy Diagnostics
              </button>
            </div>
          )}
        </div>
      </div>
      {/* CHECKPOINT 12 G: ONE new section, below Presenter & Talent Leaderboard
          and Forecast Calibration. It loads itself only when scrolled near, keeps
          its own skeleton and error state, and cannot affect any other card. */}
      {showProductIntel && <ProductIntelDashboardSection />}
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
              // RUN 5n / Step 2: the ONE derivation, so the tile cannot disagree
              // with the History row or the detail page for the same report.
              const verdictView = deriveVerdict({
                verdict: report.verdict,
                mustFixCount: report.mustFix,
                checks: report.checks,
                status: report.status,
              });
              const verdictColors = verdictTone(verdictView.tone);
              // Presentation only: the badge gets its own icon so the label is
              // never colour alone. The tile keeps the icons it already used.
              const BadgeIcon = verdictView.tone === "pass" ? CheckCircle2
                : verdictView.tone === "warn" ? Clock
                : verdictView.tone === "fail" ? AlertCircle
                : CircleHelp;
              // A row opens its report in the Analyzer. Without a job id, or without
              // access to the Analyzer, it stays a plain row rather than a dead link.
              const opens = Boolean(report.jobId) && canOpenReports;
              const Row = opens ? Link : "div";
              return (
              <Row
                key={report.id}
                {...(opens ? { href: `/analyzer?report=${encodeURIComponent(report.jobId)}`, prefetch: false } : {})}
                className={`list-item-hover dash-report-row${opens ? " dash-report-link" : ""}`}
                data-testid="dash-report-row"
                style={{
                  padding: "12px 18px", borderRadius: "8px", background: "rgba(255,255,255,0.02)",
                  border: "1px solid var(--border-subtle)"
                }}
              >
                <div className="dash-report-main">
                  <div
                    className="dash-report-tile"
                    aria-hidden="true"
                    style={{ background: verdictColors.background }}
                  >
                    {verdictView.tone === "pass" ? <Check size={18} color={verdictColors.color} />
                      : verdictView.tone === "warn" ? <AlertTriangle size={18} color={verdictColors.color} />
                      : verdictView.tone === "fail" ? <XCircle size={18} color={verdictColors.color} />
                      : <Info size={18} color={verdictColors.color} />}
                  </div>
                  <div className="dash-report-text">
                    {/* CHECKPOINT 13 D15.2: the stored name carries the upload's
                        UUID prefix ("<uuid>_New Meta.mp4"). Show the name only; the
                        stored value is untouched. */}
                    <span className="history-file-line">
                      <span
                        className="dash-report-name"
                        data-testid="dash-report-name"
                        title={displayReportFilename(report.filename)}
                      >
                        {displayReportFilename(report.filename)}
                      </span>
                      {report.version > 1 && (
                        <span className="version-badge" data-testid="dash-report-version">V{report.version}</span>
                      )}
                    </span>
                    <span className="dash-report-meta" data-testid="dash-report-meta">
                      ID: {report.videoId ? String(report.videoId).slice(0, 8) : "Unknown"} • {report.date ? new Date(report.date).toLocaleDateString() : "Recent"}
                    </span>
                  </div>
                </div>

                <div className="dash-report-side">
                  <span
                    className="dash-report-badge"
                    data-testid="dash-report-badge"
                    data-tone={verdictView.tone}
                    style={{
                      background: verdictColors.background,
                      color: verdictColors.color,
                      borderColor: verdictColors.border,
                    }}
                  >
                    <BadgeIcon size={12} aria-hidden="true" style={{ flex: "0 0 auto" }} />
                    <span>{verdictView.label}</span>
                  </span>
                  <span className="dash-report-counts" data-testid="dash-report-counts">
                    <span style={{ color: report.mustFix > 0 ? "var(--must-fix)" : "inherit" }} className="dash-report-counts-fix">{report.mustFix} Must-Fix</span>
                    <span className="dash-report-counts-rec">{report.recommended} Recommended</span>
                  </span>
                </div>
              </Row>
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

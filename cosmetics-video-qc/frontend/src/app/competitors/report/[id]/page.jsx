"use client";

import { useEffect, useState } from "react";
import {
  ArrowDownRight,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Download,
  List,
  Sparkles,
} from "lucide-react";
import { formatLastSync } from "@/lib/competitorPosts";

const INITIAL_ADS_VISIBLE = 5;

function formatValue(value, suffix = "") {
  if (value === null || value === undefined) return "not available";
  return `${value}${suffix}`;
}

function formatChange(change) {
  if (!change || change.absolute === null || change.absolute === undefined) return "not available";
  const sign = change.absolute >= 0 ? "+" : "";
  if (change.percent === null || change.percent === undefined) return `${sign}${change.absolute}`;
  return `${sign}${change.absolute} (${sign}${change.percent}%)`;
}

function computeSummaryKpis(competitors, ranking) {
  const tracked = competitors.length;
  const activeNums = competitors
    .map((c) => c?.ads?.active)
    .filter((v) => typeof v === "number" && Number.isFinite(v));
  const activeTotal = activeNums.length > 0 ? activeNums.reduce((a, b) => a + b, 0) : null;

  const newTotal = competitors.length > 0
    ? competitors.reduce((sum, c) => sum + (Array.isArray(c?.ads?.new) ? c.ads.new.length : 0), 0)
    : null;

  let bestGrowth = null;
  for (const row of ranking?.rows || []) {
    const pct = row?.values?.followers_growth_pct;
    if (typeof pct === "number" && Number.isFinite(pct)) {
      if (!bestGrowth || pct > bestGrowth.pct) {
        bestGrowth = { pct, brand: row.name || "Competitor" };
      }
    }
  }
  if (!bestGrowth) {
    for (const comp of competitors) {
      for (const data of Object.values(comp?.followers || {})) {
        const pct = data?.change_previous?.percent;
        if (typeof pct === "number" && Number.isFinite(pct)) {
          if (!bestGrowth || pct > bestGrowth.pct) {
            bestGrowth = { pct, brand: comp.name || "Competitor" };
          }
        }
      }
    }
  }

  return { tracked, activeTotal, newTotal, bestGrowth };
}

function Trend({ history }) {
  const values = (history || []).map((entry) => entry.followers).filter((v) => typeof v === "number");
  if (values.length < 2) {
    return <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>trend after the next check</span>;
  }
  const max = Math.max(...values);
  const min = Math.min(...values);
  const span = max - min || 1;
  const points = values
    .map((value, index) => {
      const x = (index / (values.length - 1)) * 100;
      const y = 24 - ((value - min) / span) * 20;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
  return (
    <svg viewBox="0 0 100 26" width="110" height="26" role="img" aria-label="follower trend">
      <polyline points={points} fill="none" stroke="#C49A6C" strokeWidth="2" />
    </svg>
  );
}

function Movement({ label }) {
  if (label === "up") return <ArrowUpRight size={13} color="#10b981" aria-label="up" />;
  if (label === "down") return <ArrowDownRight size={13} color="#ef4444" aria-label="down" />;
  if (label === "same") return <ArrowRight size={13} color="var(--text-muted)" aria-label="same" />;
  return <span className="cr-pill-new">new</span>;
}

export default function CompetitorReportPage({ params }) {
  const [reportId, setReportId] = useState(null);
  const [report, setReport] = useState(null);
  const [error, setError] = useState(null);
  const [downloading, setDownloading] = useState(false);
  const [pdfError, setPdfError] = useState(null);
  const [expandedAds, setExpandedAds] = useState({});

  useEffect(() => {
    Promise.resolve(params).then((value) => setReportId(value.id));
  }, [params]);

  useEffect(() => {
    if (!reportId) return undefined;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/competitors/reports/${reportId}`, { cache: "no-store" });
        const json = await res.json();
        if (!res.ok || json.error) throw new Error(json.error || "Report unavailable");
        if (!cancelled) setReport(json);
      } catch (err) {
        if (!cancelled) setError(err.message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [reportId]);

  const download = async () => {
    setDownloading(true);
    setPdfError(null);
    try {
      const res = await fetch(`/api/competitors/reports/${reportId}/pdf`, { cache: "no-store" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || !body.url) {
        throw new Error(body.error || "Could not prepare the PDF");
      }
      const link = document.createElement("a");
      link.href = body.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      if (body.downloadName) link.download = body.downloadName;
      link.click();
    } catch (err) {
      setPdfError(err.message || "Could not prepare the PDF");
    } finally {
      setDownloading(false);
    }
  };

  if (error) {
    return (
      <div className="glass-panel" style={{ padding: "32px" }}>
        <h1 style={{ fontSize: "18px", fontWeight: "800" }}>Report unavailable</h1>
        <p style={{ color: "var(--text-secondary)", fontSize: "13px", marginTop: "8px" }}>{error}</p>
        <a
          href="/competitors/reports"
          className="tr-btn tr-btn-ghost"
          data-testid="reports-all"
          style={{ marginTop: "14px" }}
        >
          <ArrowLeft size={14} aria-hidden="true" />
          Back to reports
        </a>
      </div>
    );
  }
  if (!report) {
    return (
      <div className="glass-panel" style={{ padding: "32px", fontSize: "13px", color: "var(--text-secondary)" }}>
        Loading report…
      </div>
    );
  }

  const facts = report.facts || {};
  const verdict = report.verdict || {};
  const competitors = facts.competitors || [];
  const ranking = facts.ranking || {};
  const ranked = (ranking.rows || []).filter((row) => row.rank !== null);
  const aiAvailable = Boolean(verdict.overall_summary);
  const isRulesVerdict = !aiAvailable || verdict.source === "rules";
  const kpis = computeSummaryKpis(competitors, ranking);
  const pdfCapability = {
    pdfAvailable: report.pdfAvailable === true || (report.pdfAvailable === undefined && report.hasPdf !== false),
    pdfUnavailableReason: report.pdfUnavailableReason || "No PDF was generated for this report",
  };
  const firstDate = String(facts.first_captured_at || "").slice(0, 10) || "not available";
  const latestDate = String(facts.latest_captured_at || "").slice(0, 10) || "not available";
  const createdLabel = report.createdAt ? formatLastSync(report.createdAt) : null;

  return (
    <div>
      <header
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          flexWrap: "wrap",
          gap: "16px",
          marginBottom: "20px",
        }}
      >
        <div style={{ minWidth: 0 }}>
          <h1 style={{ fontSize: "26px", fontWeight: "800", letterSpacing: "-0.4px" }}>
            Competitor progress report
          </h1>
          <div className="cr-report-chips">
            <span className="cr-report-chip">{firstDate} to {latestDate}</span>
            <span className="cr-report-chip">{facts.capture_count || 0} capture(s)</span>
            <span className="cr-report-chip">{competitors.length} competitor(s)</span>
            {createdLabel && createdLabel !== "Not run yet" && (
              <span className="cr-report-chip">{createdLabel}</span>
            )}
          </div>
        </div>
        <div className="cr-no-print" style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
          <a
            href="/competitors/reports"
            className="tr-btn tr-btn-ghost"
            data-testid="reports-all"
          >
            <List size={14} aria-hidden="true" />
            All reports
          </a>
          {pdfCapability.pdfAvailable ? (
            <button
              type="button"
              onClick={download}
              disabled={downloading}
              className="tr-btn tr-btn-primary"
              data-testid="report-download-pdf"
              style={{ cursor: downloading ? "wait" : "pointer" }}
            >
              <Download size={14} aria-hidden="true" /> {downloading ? "Preparing…" : "Download PDF"}
            </button>
          ) : (
            <button
              type="button"
              className="tr-btn tr-btn-ghost"
              data-testid="competitor-pdf-unavailable"
              disabled
              title={pdfCapability.pdfUnavailableReason}
            >
              <Download size={14} aria-hidden="true" /> No PDF for this report
            </button>
          )}
        </div>
      </header>

      {pdfError && (
        <p
          role="alert"
          data-testid="report-pdf-error"
          style={{ marginTop: "-10px", marginBottom: "16px", fontSize: "12px", color: "#fca5a5" }}
        >
          {pdfError}
        </p>
      )}

      {facts.history_state === "baseline" && (
        <div style={{ marginBottom: "18px", padding: "12px 14px", borderRadius: "10px", background: "rgba(196,154,108,0.14)", border: "1px solid rgba(196,154,108,0.45)", fontSize: "13px", color: "#f3d7b0" }}>
          Baseline recorded; run the check again to see progress.
        </div>
      )}

      <section aria-label="Report summary KPIs" className="cr-kpi-grid" data-testid="report-kpi-strip">
        <div className="cr-kpi-card">
          <div className="cr-kpi-label">Competitors tracked</div>
          <div className="cr-kpi-value">{kpis.tracked}</div>
          <div className="cr-kpi-sub">{facts.capture_count || 0} capture(s) compared</div>
        </div>
        <div className="cr-kpi-card">
          <div className="cr-kpi-label">Active ads total</div>
          <div className="cr-kpi-value">{kpis.activeTotal !== null ? kpis.activeTotal : "not available"}</div>
          <div className="cr-kpi-sub">Across tracked brands</div>
        </div>
        <div className="cr-kpi-card">
          <div className="cr-kpi-label">New ads total</div>
          <div className="cr-kpi-value">{kpis.newTotal !== null ? kpis.newTotal : "not available"}</div>
          <div className="cr-kpi-sub">Added since previous capture</div>
        </div>
        <div className="cr-kpi-card">
          <div className="cr-kpi-label">Best follower growth</div>
          <div className="cr-kpi-value">
            {kpis.bestGrowth
              ? `${kpis.bestGrowth.pct >= 0 ? "+" : ""}${kpis.bestGrowth.pct}%`
              : "not available"}
          </div>
          <div className="cr-kpi-sub">{kpis.bestGrowth ? kpis.bestGrowth.brand : "needs two captures"}</div>
        </div>
      </section>

      <section className="glass-panel" style={{ padding: "20px", marginBottom: "18px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "8px", marginBottom: "10px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <Sparkles size={15} color="#38bdf8" aria-hidden="true" />
            <h2 style={{ fontSize: "12px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase", margin: 0 }}>
              AI summary
            </h2>
          </div>
          {isRulesVerdict ? (
            <span className="cr-report-chip" data-testid="report-ai-badge">Generated by rules</span>
          ) : (
            <span className="cr-report-chip" data-testid="report-ai-badge">{report.model || "AI model"}</span>
          )}
        </div>
        {aiAvailable ? (
          <>
            <p style={{ fontSize: "14px", lineHeight: 1.65, color: "#fff" }}>{verdict.overall_summary}</p>
            <p style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "8px" }}>
              {verdict.source === "rules"
                ? "Generated by rules, AI summary unavailable. Every number in this report is computed by code."
                : `Written by ${report.model || "the AI model"} from the facts below. Every number in this report is computed by code.`}
            </p>
          </>
        ) : (
          <p style={{ fontSize: "13px", color: "var(--text-secondary)" }}>
            AI summary unavailable — this report shows the code-computed facts only.
          </p>
        )}
      </section>

      {ranked.length > 0 && (
        <section className="glass-panel" style={{ padding: "20px", marginBottom: "18px" }}>
          <h2 style={{ fontSize: "15px", fontWeight: "800", marginBottom: "12px" }}>Overall ranking</h2>
          <div className="cr-table-scroll">
            <table
              className="cr-ranking-table"
              aria-label="Overall competitor ranking"
              style={{ width: "100%", minWidth: "560px", borderCollapse: "collapse", fontSize: "12px" }}
            >
              <thead>
                <tr style={{ color: "var(--text-muted)", textAlign: "left" }}>
                  <th style={{ padding: "8px" }}>#</th>
                  <th style={{ padding: "8px" }}>Competitor</th>
                  <th style={{ padding: "8px" }}>Follower growth</th>
                  <th style={{ padding: "8px" }}>Active ads</th>
                  <th style={{ padding: "8px" }}>New ads</th>
                  <th style={{ padding: "8px" }}>Avg days running</th>
                </tr>
              </thead>
              <tbody>
                {ranked.map((row) => {
                  const growth = row.values?.followers_growth_pct;
                  const isTop3 = typeof row.rank === "number" && row.rank <= 3;
                  return (
                    <tr
                      key={row.competitor_id || row.name || `rank-${row.rank}`}
                      className={isTop3 ? "cr-rank-top" : undefined}
                      style={{ borderTop: "1px solid var(--border-subtle)" }}
                    >
                      <td style={{ padding: "8px" }}>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                          <span className="cr-rank-badge">{row.rank}</span>
                          <Movement label={row.movement_label} />
                        </span>
                      </td>
                      <td style={{ padding: "8px", fontWeight: "700", color: "#fff" }}>{row.name}</td>
                      <td
                        style={{
                          padding: "8px",
                          fontWeight: typeof growth === "number" ? "700" : "400",
                          color: typeof growth === "number"
                            ? (growth >= 0 ? "#6ee7b7" : "#fca5a5")
                            : "var(--text-muted)",
                        }}
                      >
                        {typeof growth === "number"
                          ? `${growth >= 0 ? "+" : ""}${growth}%`
                          : "not available"}
                      </td>
                      <td style={{ padding: "8px" }}>{formatValue(row.values?.active_ads)}</td>
                      <td style={{ padding: "8px" }}>{formatValue(row.values?.new_ads)}</td>
                      <td style={{ padding: "8px" }}>{formatValue(row.values?.avg_days_running_active)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "8px" }}>
            Rank is the average of the metric ranks that have data; a competitor without data on a metric is excluded from that metric, never ranked last.
          </p>
        </section>
      )}

      {competitors.map((competitor) => {
        const ads = competitor.ads || {};
        const entry = (verdict.per_competitor || []).find((row) => row.competitor_id === competitor.competitor_id);
        const longest = ads.longest_running || {};
        const detail = ads.detail || [];
        const compKey = competitor.competitor_id || competitor.name;
        const showAll = Boolean(expandedAds[compKey]);
        const visibleDetail = showAll ? detail : detail.slice(0, INITIAL_ADS_VISIBLE);

        return (
          <section key={compKey} className="glass-panel" style={{ padding: "20px", marginBottom: "18px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "12px", flexWrap: "wrap" }}>
              <h2 style={{ fontSize: "16px", fontWeight: "800" }}>{competitor.name}</h2>
              <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                {competitor.capture_count} capture(s) · {competitor.history_state}
              </span>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: "12px", marginTop: "12px" }}>
              {Object.entries(competitor.followers || {}).length === 0 && (
                <div style={{ fontSize: "12px", color: "var(--text-muted)" }}>Followers: not available</div>
              )}
              {Object.entries(competitor.followers || {}).map(([platform, data]) => (
                <div key={platform} style={{ padding: "10px 12px", borderRadius: "10px", background: "rgba(255,255,255,0.03)", border: "1px solid var(--border-subtle)" }}>
                  <div style={{ fontSize: "10px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase" }}>{platform}</div>
                  <div style={{ fontSize: "18px", fontWeight: "800", color: "#fff" }}>{formatValue(data.latest)}</div>
                  <div style={{ fontSize: "11px", color: "var(--text-secondary)" }}>change {formatChange(data.change_previous)}</div>
                  {data.latest === null && data.likes_total !== null && data.likes_total !== undefined && (
                    <div style={{ fontSize: "11px", color: "var(--text-secondary)" }}>
                      page likes {formatValue(data.likes_total)} · change {formatChange(data.likes_change_previous)}
                    </div>
                  )}
                  <Trend history={data.history} />
                </div>
              ))}
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: "10px", marginTop: "14px", fontSize: "12px" }}>
              <div><span style={{ color: "var(--text-muted)" }}>Active ads</span><div style={{ fontWeight: "700", color: "#fff" }}>{formatValue(ads.active)}</div></div>
              <div><span style={{ color: "var(--text-muted)" }}>New</span><div style={{ fontWeight: "700", color: "#fff" }}>{(ads.new || []).length}</div></div>
              <div><span style={{ color: "var(--text-muted)" }}>Rotated out</span><div style={{ fontWeight: "700", color: "#fff" }}>{(ads.rotated_out || []).length}</div></div>
              <div><span style={{ color: "var(--text-muted)" }}>Stopped</span><div style={{ fontWeight: "700", color: "#fff" }}>{(ads.stopped || []).length}</div></div>
              <div><span style={{ color: "var(--text-muted)" }}>Longest running</span><div style={{ fontWeight: "700", color: "#fff" }}>{longest.days_running !== undefined && longest.days_running !== null ? `${longest.days_running} days` : "not available"}</div></div>
              <div><span style={{ color: "var(--text-muted)" }}>Variants</span><div style={{ fontWeight: "700", color: "#fff" }}>{formatValue(ads.variants)}</div></div>
            </div>

            {entry && (
              <div style={{ marginTop: "14px", padding: "12px", borderRadius: "10px", background: "rgba(56,189,248,0.07)", border: "1px solid rgba(56,189,248,0.25)" }}>
                <div style={{ fontSize: "12px", color: "#fff" }}>{entry.verdict}</div>
                {entry.strengths?.length > 0 && (
                  <div className="cr-chip-list" aria-label="Strengths">
                    {entry.strengths.map((item) => (
                      <span key={item} className="cr-chip-strength">{item}</span>
                    ))}
                  </div>
                )}
                {entry.risks?.length > 0 && (
                  <div className="cr-chip-list" aria-label="Risks">
                    {entry.risks.map((item) => (
                      <span key={item} className="cr-chip-risk">{item}</span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {detail.length > 0 && (
              <div style={{ marginTop: "14px" }}>
                <div className="cr-table-scroll">
                  <table
                    aria-label={`${competitor.name} ads`}
                    style={{ width: "100%", minWidth: "520px", borderCollapse: "collapse", fontSize: "12px" }}
                  >
                    <thead>
                      <tr style={{ color: "var(--text-muted)", textAlign: "left" }}>
                        <th style={{ padding: "6px 8px" }}>Started</th>
                        <th style={{ padding: "6px 8px" }}>Days</th>
                        <th style={{ padding: "6px 8px" }}>Status</th>
                        <th style={{ padding: "6px 8px" }}>Platforms</th>
                        <th style={{ padding: "6px 8px" }}>Ad text</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleDetail.map((ad) => (
                        <tr key={ad.ad_id} style={{ borderTop: "1px solid var(--border-subtle)" }}>
                          <td style={{ padding: "6px 8px", whiteSpace: "nowrap" }}>{ad.start_date || "not available"}</td>
                          <td style={{ padding: "6px 8px" }}>{formatValue(ad.days_running)}</td>
                          <td style={{ padding: "6px 8px" }}>{ad.is_active === false ? "stopped" : "active"}</td>
                          <td style={{ padding: "6px 8px" }}>{(ad.platforms || []).join(", ") || "not available"}</td>
                          <td style={{ padding: "6px 8px", maxWidth: "420px" }}>{ad.text_excerpt || "not available"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {detail.length > INITIAL_ADS_VISIBLE && (
                  <button
                    type="button"
                    className="tr-btn tr-btn-ghost tr-btn-sm cr-no-print"
                    aria-expanded={showAll}
                    data-testid={`report-ads-toggle-${compKey}`}
                    onClick={() => setExpandedAds((prev) => ({ ...prev, [compKey]: !prev[compKey] }))}
                    style={{ marginTop: "8px" }}
                  >
                    {showAll ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
                    {showAll ? "Show fewer" : `Show all (${detail.length})`}
                  </button>
                )}
              </div>
            )}
          </section>
        );
      })}

      {(verdict.recommended_actions || []).length > 0 && (
        <section className="glass-panel" style={{ padding: "20px", marginBottom: "18px" }}>
          <h2 style={{ fontSize: "15px", fontWeight: "800", marginBottom: "10px" }}>Recommended actions</h2>
          <ul style={{ margin: 0, paddingLeft: "18px", fontSize: "13px", color: "#fff", lineHeight: 1.7 }}>
            {verdict.recommended_actions.map((action) => (
              <li key={action}>{action}</li>
            ))}
          </ul>
        </section>
      )}

      <footer style={{ fontSize: "11px", color: "var(--text-muted)", lineHeight: 1.7, paddingBottom: "12px" }}>
        <strong>Data limits:</strong> Meta returns no likes, comments, shares, spend, reach or impressions for Sri Lanka,
        and the TikTok ad library has no data for Sri Lanka, so TikTok ads are not covered. Missing values are shown as
        &quot;not available&quot;, never as zero. Every number here comes from our own repeated captures.
      </footer>
    </div>
  );
}

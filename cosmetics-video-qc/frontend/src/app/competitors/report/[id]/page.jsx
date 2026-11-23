"use client";

import { useEffect, useState } from "react";
import { ArrowDownRight, ArrowRight, ArrowUpRight, Download, Sparkles } from "lucide-react";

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
  return <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>new</span>;
}

export default function CompetitorReportPage({ params }) {
  const [reportId, setReportId] = useState(null);
  const [report, setReport] = useState(null);
  const [error, setError] = useState(null);
  const [downloading, setDownloading] = useState(false);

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
    try {
      const res = await fetch(`/api/competitors/reports/${reportId}/pdf`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || "PDF generation failed");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `competitor-report-${String(reportId).slice(0, 8)}.pdf`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.message);
    } finally {
      setDownloading(false);
    }
  };

  if (error) {
    return (
      <div className="glass-panel" style={{ padding: "32px" }}>
        <h1 style={{ fontSize: "18px", fontWeight: "800" }}>Report unavailable</h1>
        <p style={{ color: "var(--text-secondary)", fontSize: "13px", marginTop: "8px" }}>{error}</p>
        <a href="/competitors/reports" style={{ color: "#38bdf8", fontSize: "13px" }}>Back to reports</a>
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
  // RUN 11 / F-09: what the API says this deployment can do. A payload without the flag
  // is treated as "available" so an older cached response cannot disable a working button.
  const pdfCapability = {
    pdfAvailable: report.pdfAvailable !== false,
    pdfUnavailableReason: report.pdfUnavailableReason || "PDF export is unavailable",
  };

  return (
    <div>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: "16px", marginBottom: "22px" }}>
        <div>
          <h1 style={{ fontSize: "26px", fontWeight: "800", letterSpacing: "-0.4px" }}>Competitor progress report</h1>
          <p style={{ color: "var(--text-secondary)", fontSize: "13px", marginTop: "4px" }}>
            {String(facts.first_captured_at || "").slice(0, 10) || "not available"} to{" "}
            {String(facts.latest_captured_at || "").slice(0, 10) || "not available"} ·{" "}
            {facts.capture_count || 0} capture(s) · {competitors.length} competitor(s) ·{" "}
            {new Date(report.createdAt).toLocaleString()}
          </p>
        </div>
        <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
          <a href="/competitors/reports" style={{ fontSize: "12px", color: "var(--text-secondary)" }}>All reports</a>
          {/* RUN 11 / F-09: the PDF renderer needs the backend host (Python). The
              report payload says whether this deployment can do it, so the button is
              disabled with honest text instead of failing with a 503 after a click. */}
          {pdfCapability.pdfAvailable ? (
            <button
              onClick={download}
              disabled={downloading}
              style={{
                display: "flex", alignItems: "center", gap: "6px", padding: "9px 14px", borderRadius: "10px",
                background: "rgba(255,255,255,0.06)", border: "1px solid var(--border-subtle)",
                color: "#fff", fontSize: "12px", fontWeight: "700", cursor: downloading ? "wait" : "pointer",
              }}
            >
              <Download size={14} /> {downloading ? "Building PDF…" : "Download PDF"}
            </button>
          ) : (
            <button
              type="button"
              data-testid="competitor-pdf-unavailable"
              disabled
              title={pdfCapability.pdfUnavailableReason}
              style={{
                display: "flex", alignItems: "center", gap: "6px", padding: "9px 14px", borderRadius: "10px",
                background: "rgba(255,255,255,0.03)", border: "1px solid var(--border-subtle)",
                color: "var(--text-muted)", fontSize: "12px", fontWeight: "700", cursor: "not-allowed",
              }}
            >
              <Download size={14} /> PDF export unavailable
            </button>
          )}
        </div>
      </header>

      {!pdfCapability.pdfAvailable && (
        <p data-testid="competitor-pdf-note" style={{ marginTop: "-10px", marginBottom: "18px", fontSize: "11px", color: "var(--text-muted)" }}>
          {pdfCapability.pdfUnavailableReason}. The report is fully readable on this page.
        </p>
      )}

      {facts.history_state === "baseline" && (
        <div style={{ marginBottom: "18px", padding: "12px 14px", borderRadius: "10px", background: "rgba(196,154,108,0.14)", border: "1px solid rgba(196,154,108,0.45)", fontSize: "13px", color: "#f3d7b0" }}>
          Baseline recorded; run the check again to see progress.
        </div>
      )}

      <section className="glass-panel" style={{ padding: "20px", marginBottom: "18px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "8px" }}>
          <Sparkles size={15} color="#38bdf8" />
          <span style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase" }}>AI summary</span>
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
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
              <thead>
                <tr style={{ color: "var(--text-muted)", textAlign: "left" }}>
                  <th style={{ padding: "6px 8px" }}>#</th>
                  <th style={{ padding: "6px 8px" }}>Competitor</th>
                  <th style={{ padding: "6px 8px" }}>Follower growth</th>
                  <th style={{ padding: "6px 8px" }}>Active ads</th>
                  <th style={{ padding: "6px 8px" }}>New ads</th>
                  <th style={{ padding: "6px 8px" }}>Avg days running</th>
                </tr>
              </thead>
              <tbody>
                {ranked.map((row) => (
                  <tr key={row.competitor_id || row.name || `rank-${row.rank}`} style={{ borderTop: "1px solid var(--border-subtle)" }}>
                    <td style={{ padding: "7px 8px" }}>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: "4px" }}>
                        {row.rank} <Movement label={row.movement_label} />
                      </span>
                    </td>
                    <td style={{ padding: "7px 8px", fontWeight: "700" }}>{row.name}</td>
                    <td style={{ padding: "7px 8px" }}>{formatValue(row.values?.followers_growth_pct, "%")}</td>
                    <td style={{ padding: "7px 8px" }}>{formatValue(row.values?.active_ads)}</td>
                    <td style={{ padding: "7px 8px" }}>{formatValue(row.values?.new_ads)}</td>
                    <td style={{ padding: "7px 8px" }}>{formatValue(row.values?.avg_days_running_active)}</td>
                  </tr>
                ))}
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
        return (
          <section key={competitor.competitor_id} className="glass-panel" style={{ padding: "20px", marginBottom: "18px" }}>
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

            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "10px", marginTop: "14px", fontSize: "12px" }}>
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
                  <div style={{ fontSize: "11px", color: "#a7f3d0", marginTop: "6px" }}>Strengths: {entry.strengths.join("; ")}</div>
                )}
                {entry.risks?.length > 0 && (
                  <div style={{ fontSize: "11px", color: "#fca5a5", marginTop: "4px" }}>Risks: {entry.risks.join("; ")}</div>
                )}
              </div>
            )}


            {(ads.detail || []).length > 0 && (
              <div style={{ marginTop: "14px", overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px" }}>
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
                    {(ads.detail || []).map((ad) => (
                      <tr key={ad.ad_id} style={{ borderTop: "1px solid var(--border-subtle)" }}>
                        <td style={{ padding: "6px 8px" }}>{ad.start_date || "not available"}</td>
                        <td style={{ padding: "6px 8px" }}>{formatValue(ad.days_running)}</td>
                        <td style={{ padding: "6px 8px" }}>{ad.is_active === false ? "stopped" : "active"}</td>
                        <td style={{ padding: "6px 8px" }}>{(ad.platforms || []).join(", ") || "not available"}</td>
                        <td style={{ padding: "6px 8px", maxWidth: "420px" }}>{ad.text_excerpt || "not available"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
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


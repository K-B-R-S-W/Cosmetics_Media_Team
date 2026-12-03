"use client";

import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { SRI_LANKA_TIME_ZONE } from "@/lib/competitorPosts";

function formatReportDate(value) {
  if (!value) return "Date unknown";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Date unknown";
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: SRI_LANKA_TIME_ZONE,
  }).format(date);
}

export default function CompetitorReportsPage() {
  const [reports, setReports] = useState([]);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch("/api/competitors/reports", { cache: "no-store" });
        const json = await res.json();
        if (!res.ok || json.error) throw new Error(json.error || "Reports unavailable");
        setReports(json.reports || []);
      } catch (err) {
        setError(err.message);
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  return (
    <div>
      <header
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          flexWrap: "wrap",
          gap: "12px",
          marginBottom: "20px",
        }}
      >
        <div>
          <h1 style={{ fontSize: "24px", fontWeight: "800", letterSpacing: "-0.4px" }}>Competitor reports</h1>
          <p style={{ color: "var(--text-secondary)", fontSize: "13px", marginTop: "4px" }}>
            Every saved progress check. Open one to read the report or download the PDF.
          </p>
        </div>
        <a
          href="/competitors"
          className="tr-btn tr-btn-ghost"
          data-testid="reports-back"
        >
          <ArrowLeft size={14} aria-hidden="true" />
          Back to competitor intelligence
        </a>
      </header>

      {loading && <div className="glass-panel" style={{ padding: "24px", fontSize: "13px" }}>Loading reports…</div>}
      {error && <div className="glass-panel" style={{ padding: "24px", fontSize: "13px", color: "#fca5a5" }}>{error}</div>}
      {!loading && !error && reports.length === 0 && (
        <div className="glass-panel" style={{ padding: "32px", fontSize: "13px", color: "var(--text-secondary)" }}>
          No report yet. Run &quot;Check progress&quot; on the Ad Intelligence tab.
        </div>
      )}

      {reports.length > 0 && (
        <div className="glass-panel cr-reports-scroll" style={{ padding: "18px" }}>
          <table
            className="cr-reports-table"
            style={{ width: "100%", minWidth: "560px", borderCollapse: "collapse", fontSize: "13px" }}
          >
            <thead>
              <tr style={{ color: "var(--text-muted)", textAlign: "left", fontSize: "11px", textTransform: "uppercase" }}>
                <th style={{ padding: "8px 10px" }}>Created (Sri Lanka)</th>
                <th style={{ padding: "8px 10px" }}>AI summary</th>
                <th style={{ padding: "8px 10px" }}>Model</th>
                <th style={{ padding: "8px 10px", textAlign: "right" }}>Report</th>
              </tr>
            </thead>
            <tbody>
              {reports.map((report, index) => {
                const included = report.status === "ready";
                return (
                  <tr key={report.id} style={{ borderTop: "1px solid var(--border-subtle)" }}>
                    <td style={{ padding: "10px", whiteSpace: "nowrap" }}>
                      <span style={{ fontWeight: 600, color: "#fff" }}>{formatReportDate(report.createdAt)}</span>
                      {index === 0 && (
                        <span
                          data-testid="report-latest-badge"
                          style={{
                            marginLeft: "8px",
                            fontSize: "10px",
                            fontWeight: 700,
                            padding: "2px 7px",
                            borderRadius: "999px",
                            background: "rgba(56, 189, 248, 0.14)",
                            border: "1px solid rgba(56, 189, 248, 0.35)",
                            color: "#7dd3fc",
                          }}
                        >
                          Latest
                        </span>
                      )}
                    </td>
                    <td style={{ padding: "10px" }}>
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          height: "22px",
                          padding: "0 8px",
                          borderRadius: "999px",
                          fontSize: "11px",
                          fontWeight: 700,
                          background: included ? "rgba(16, 185, 129, 0.12)" : "rgba(148, 163, 184, 0.12)",
                          border: included ? "1px solid rgba(16, 185, 129, 0.35)" : "1px solid rgba(148, 163, 184, 0.3)",
                          color: included ? "#6ee7b7" : "#cbd5e1",
                        }}
                      >
                        {included ? "included" : "unavailable"}
                      </span>
                    </td>
                    <td style={{ padding: "10px", color: "var(--text-muted)", fontSize: "12px" }}>
                      {report.model || "—"}
                    </td>
                    <td style={{ padding: "10px", textAlign: "right", whiteSpace: "nowrap" }}>
                      <a
                        href={`/competitors/report/${report.id}`}
                        className="tr-btn tr-btn-primary tr-btn-sm cr-btn-primary-sm"
                        data-testid={`report-open-${report.id}`}
                      >
                        Open report
                        <ArrowRight size={13} aria-hidden="true" />
                      </a>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

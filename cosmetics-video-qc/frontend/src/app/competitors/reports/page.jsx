"use client";

import { useEffect, useState } from "react";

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
      <header style={{ marginBottom: "20px" }}>
        <h1 style={{ fontSize: "24px", fontWeight: "800", letterSpacing: "-0.4px" }}>Competitor reports</h1>
        <p style={{ color: "var(--text-secondary)", fontSize: "13px", marginTop: "4px" }}>
          Every saved progress check. Open one to read the report or download the PDF.
        </p>
        <a href="/competitors" style={{ color: "#38bdf8", fontSize: "12px" }}>← Back to competitor intelligence</a>
      </header>

      {loading && <div className="glass-panel" style={{ padding: "24px", fontSize: "13px" }}>Loading reports…</div>}
      {error && <div className="glass-panel" style={{ padding: "24px", fontSize: "13px", color: "#fca5a5" }}>{error}</div>}
      {!loading && !error && reports.length === 0 && (
        <div className="glass-panel" style={{ padding: "32px", fontSize: "13px", color: "var(--text-secondary)" }}>
          No report yet. Run &quot;Check progress&quot; on the Ad Intelligence tab.
        </div>
      )}

      {reports.length > 0 && (
        <div className="glass-panel" style={{ padding: "18px", overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "13px" }}>
            <thead>
              <tr style={{ color: "var(--text-muted)", textAlign: "left" }}>
                <th style={{ padding: "8px" }}>Created</th>
                <th style={{ padding: "8px" }}>AI summary</th>
                <th style={{ padding: "8px" }}>Model</th>
                <th style={{ padding: "8px" }}>Report</th>
              </tr>
            </thead>
            <tbody>
              {reports.map((report) => (
                <tr key={report.id} style={{ borderTop: "1px solid var(--border-subtle)" }}>
                  <td style={{ padding: "8px" }}>{new Date(report.createdAt).toLocaleString()}</td>
                  <td style={{ padding: "8px" }}>{report.status === "ready" ? "included" : "unavailable"}</td>
                  <td style={{ padding: "8px", color: "var(--text-secondary)" }}>{report.model || "—"}</td>
                  <td style={{ padding: "8px" }}>
                    <a href={`/competitors/report/${report.id}`} style={{ color: "#38bdf8", fontWeight: "700" }}>
                      Open →
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

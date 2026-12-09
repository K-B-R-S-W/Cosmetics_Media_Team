"use client";

import { CheckCircle2 } from "lucide-react";
import { NO_ISSUES_TEXT, shouldShowCtaVerdict, visibleIssues } from "@/lib/reportMapping";
import { qualityMetricPill } from "../analyzerHelpers";

export default function ReportFindingsSection({ reportData }) {
  const issues = visibleIssues(reportData.findings);

  return (
    <>
      <div className="glass-panel" data-testid="findings-card" style={{ padding: "24px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "20px" }}>
          <h3 style={{ fontSize: "16px", fontWeight: "700" }}>Quality Findings & Evidence</h3>
          <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
            {issues.length} findings recorded
          </span>
        </div>

        {issues.length === 0 ? (
          <div style={{ padding: "36px 20px", textAlign: "center" }}>
            <CheckCircle2 size={32} color="var(--pass)" style={{ margin: "0 auto 8px" }} />
            <p style={{ fontSize: "14px", fontWeight: "700", color: "#fff" }}>{NO_ISSUES_TEXT}</p>
            <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "4px" }}>
              Safe zones, typography, voice loudness, and visual boundaries all passed inspection.
            </p>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
            {issues.map(f => (
              <div key={f.id} data-testid="finding-card" style={{
                padding: "16px 18px", borderRadius: "10px",
                background: "rgba(0,0,0,0.3)", border: "1px solid var(--border-subtle)",
              }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px", gap: "10px", flexWrap: "wrap", rowGap: "6px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
                    <span className={`badge ${f.severity.toLowerCase().replace("_", "-")}`} style={{ lineHeight: 1.4 }}>
                      {f.severityLabel || f.severity}
                    </span>
                    <span style={{ fontSize: "12px", color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
                      {f.timestamp
                        || (String(f?.evidence?.status || "").toLowerCase() === "unknown" ? "unknown" : "Whole video")}
                    </span>
                  </div>
                  <span className={`badge ${f.category?.toLowerCase()}`} style={{ fontSize: "10px", padding: "2px 8px" }}>
                    {f.category}
                  </span>
                </div>

                <h4 data-testid="finding-title" style={{ fontSize: "14px", fontWeight: "700", marginBottom: "4px", color: "#fff" }}>{f.title}</h4>

                {shouldShowCtaVerdict(f, reportData.ctaVerdict) && (
                  <div style={{
                    display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap",
                    margin: "6px 0 8px", fontSize: "11px", fontWeight: "700",
                  }}>
                    <span style={{
                      padding: "3px 8px", borderRadius: "6px",
                      background: reportData.ctaVerdict.verdict === "present"
                        ? "rgba(16, 185, 129, 0.15)" : "rgba(245, 158, 11, 0.12)",
                      border: `1px solid ${reportData.ctaVerdict.verdict === "present"
                        ? "rgba(16, 185, 129, 0.35)" : "rgba(245, 158, 11, 0.35)"}`,
                      color: reportData.ctaVerdict.verdict === "present" ? "var(--pass)" : "#fcd34d",
                      textTransform: "uppercase",
                    }}>
                      CTA verdict: {reportData.ctaVerdict.verdict}
                    </span>
                    {reportData.ctaVerdict.conflict && (
                      <span style={{ color: "var(--must-fix)", fontWeight: "600" }}>
                        sources disagree ({reportData.ctaVerdict.sources
                          .map(s => `${s.source}=${s.polarity}`).join(", ")})
                      </span>
                    )}
                    <span style={{ color: "var(--text-muted)", fontWeight: "600" }}>
                      confidence: {reportData.ctaVerdict.confidence ?? "unknown"}
                    </span>
                  </div>
                )}
                <p style={{ fontSize: "13px", color: "var(--text-secondary)", marginBottom: "8px" }}>{f.description}</p>

                {f.recommendation && (
                  <div style={{
                    padding: "10px", borderRadius: "6px", background: "rgba(255,255,255,0.02)",
                    fontSize: "12px", color: "var(--text-muted)", borderLeft: "3px solid var(--border-subtle)",
                  }}>
                    <span style={{ fontWeight: "700", color: "#fff" }}>Action: </span>{f.recommendation}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="glass-panel" data-testid="technical-quality" style={{ padding: "24px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", marginBottom: "6px" }}>
          <h3 style={{ fontSize: "16px", fontWeight: "700" }}>Technical quality</h3>
          <span data-testid="technical-quality-count" style={{ fontSize: "12px", color: "var(--text-muted)", whiteSpace: "nowrap" }}>
            {reportData.quality ? `${reportData.quality.metrics.length} metrics` : "Not measured"}
          </span>
        </div>
        <p data-testid="technical-quality-subtitle" style={{ fontSize: "12px", color: "var(--text-secondary)", marginBottom: "16px" }}>
          {reportData.quality ? (
            <>
              {reportData.quality.width && reportData.quality.height
                ? `${reportData.quality.width}x${reportData.quality.height}`
                : "resolution unknown"}
              {reportData.quality.fps ? ` · ${Number(reportData.quality.fps).toFixed(2)} fps` : ""}
              {reportData.quality.seconds !== null
                ? ` · measured in ${reportData.quality.seconds.toFixed(1)}s`
                : ""}
              {" · ffprobe + OpenCV, no AI"}
            </>
          ) : "The deterministic quality metrics were not measured for this report."}
        </p>
        {reportData.quality ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            {reportData.quality.metrics.map(metric => {
              const pill = qualityMetricPill(metric);
              return (
                <div key={metric.id} data-testid="quality-metric" style={{
                  display: "grid",
                  gridTemplateColumns: "minmax(0, 1.3fr) minmax(0, 1fr) 112px",
                  columnGap: "12px", rowGap: "4px", alignItems: "baseline",
                  padding: "12px 14px", borderRadius: "10px",
                  background: "rgba(0,0,0,0.3)", border: "1px solid var(--border-subtle)",
                }}>
                  <span data-testid="quality-metric-name" style={{ fontSize: "13px", fontWeight: "700", color: "#fff", minWidth: 0, overflowWrap: "anywhere" }}>
                    {metric.label}
                  </span>
                  <span data-testid="quality-metric-value" style={{ fontSize: "13px", color: "var(--text-secondary)", fontFamily: "var(--font-mono)", minWidth: 0, overflowWrap: "anywhere" }}>
                    {metric.value === null || metric.value === undefined
                      ? "not measured"
                      : `${metric.value}${metric.unit ? ` ${metric.unit}` : ""}`}
                  </span>
                  <span data-testid="quality-metric-pill-cell" style={{ justifySelf: "end", display: "flex", justifyContent: "flex-end", width: "100%" }}>
                    <span data-testid="quality-metric-pill" className={`badge ${pill.badge}`} style={{ fontSize: "10px", padding: "2px 8px", whiteSpace: "nowrap" }}>
                      {pill.text}
                    </span>
                  </span>
                  {metric.detail && (
                    <span data-testid="quality-metric-detail" style={{ gridColumn: "1 / -1", fontSize: "12px", color: "var(--text-secondary)", lineHeight: 1.5 }}>
                      {metric.detail}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div style={{ fontSize: "12px", color: "var(--text-secondary)" }}>Not measured</div>
        )}
      </div>
    </>
  );
}

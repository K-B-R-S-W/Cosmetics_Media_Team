"use client";

import { CheckCircle2 } from "lucide-react";
import { NO_ISSUES_TEXT, shouldShowCtaVerdict, visibleIssues } from "@/lib/reportMapping";
import { formatCtaStatus, qualityMetricPill } from "../analyzerHelpers";
import FindingImage from "./FindingImage";

const RATING_ORDER = { poor: 0, fair: 1, good: 2, excellent: 3 };
const RATING_STEPS = { poor: 1, fair: 2, good: 3, excellent: 4 };
const RATING_COLORS = {
  poor: "var(--must-fix)",
  fair: "var(--recommended)",
  good: "var(--accent-cyan)",
  excellent: "var(--pass)",
};

function normalizedRating(metric) {
  const pill = qualityMetricPill(metric);
  const raw = String(metric?.rating || "").trim().toLowerCase();
  if (raw in RATING_ORDER) return raw;
  const text = String(pill.text || "").trim().toLowerCase();
  if (text in RATING_ORDER) return text;
  return "not rated";
}

const RATING_LABELS = {
  poor: "Poor",
  fair: "Fair",
  good: "Good",
  excellent: "Excellent",
  "not rated": "Not rated",
};

const SUMMARY_PILL_STYLES = {
  poor: { dot: "var(--must-fix)", color: "#fca5a5", bg: "rgba(239, 68, 68, 0.14)", border: "rgba(239, 68, 68, 0.35)" },
  fair: { dot: "var(--recommended)", color: "#fcd34d", bg: "rgba(245, 158, 11, 0.14)", border: "rgba(245, 158, 11, 0.35)" },
  good: { dot: "var(--accent-cyan)", color: "#67e8f9", bg: "rgba(6, 182, 212, 0.14)", border: "rgba(6, 182, 212, 0.35)" },
  excellent: { dot: "var(--pass)", color: "#6ee7b7", bg: "rgba(16, 185, 129, 0.14)", border: "rgba(16, 185, 129, 0.35)" },
  "not rated": { dot: "var(--text-muted)", color: "var(--text-secondary)", bg: "rgba(148, 163, 184, 0.12)", border: "rgba(148, 163, 184, 0.28)" },
};

function buildQualitySummaryItems(metrics = []) {
  const counts = { poor: 0, fair: 0, good: 0, excellent: 0, "not rated": 0 };
  for (const m of metrics) {
    const key = normalizedRating(m);
    counts[key] = (counts[key] || 0) + 1;
  }
  const order = ["poor", "fair", "good", "excellent", "not rated"];
  return order
    .filter((k) => counts[k] > 0)
    .map((k) => ({ key: k, count: counts[k], label: RATING_LABELS[k] }));
}

function sortMetricsWorstFirst(metrics = []) {
  return [...metrics].sort((a, b) => {
    const ra = normalizedRating(a);
    const rb = normalizedRating(b);
    const oa = ra in RATING_ORDER ? RATING_ORDER[ra] : 4;
    const ob = rb in RATING_ORDER ? RATING_ORDER[rb] : 4;
    return oa - ob;
  });
}

function FindingCard({ f, ctaVerdict }) {
  const ctaStatus = shouldShowCtaVerdict(f, ctaVerdict) ? formatCtaStatus(ctaVerdict) : null;
  return (
    <div data-testid="finding-card" style={{
      padding: "16px 18px", borderRadius: "10px",
      background: "rgba(0,0,0,0.3)", border: "1px solid var(--border-subtle)",
      ...(f.image ? { display: "flex", alignItems: "flex-start", gap: "14px" } : {}),
    }}>
      {f.image && <FindingImage src={f.image} title={f.title} timestamp={f.timestamp} />}
      <div style={{ minWidth: 0, flex: 1, overflowWrap: "anywhere" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px", gap: "10px", flexWrap: "wrap", rowGap: "6px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0, flexWrap: "wrap", rowGap: "4px" }}>
          <span className={`badge ${f.severity.toLowerCase().replace("_", "-")}`} style={{ lineHeight: 1.4, whiteSpace: "nowrap" }}>
            {f.severity === "MUST_FIX" ? "Must fix" : "To check"}
          </span>
          <span style={{ fontSize: "12px", color: "var(--text-muted)", fontFamily: "var(--font-mono)", whiteSpace: "nowrap" }}>
            {f.timestamp
              || (String(f?.evidence?.status || "").toLowerCase() === "unknown" ? "unknown" : "Whole video")}
          </span>
        </div>
        <span className={`badge ${f.category?.toLowerCase()}`} style={{ fontSize: "10px", padding: "2px 8px" }}>
          {f.category}
        </span>
      </div>

      <h4 data-testid="finding-title" style={{ fontSize: "14px", fontWeight: "700", marginBottom: "4px", color: "#fff" }}>{f.title}</h4>

      {ctaStatus && (
        <div data-testid="cta-status" style={{
          display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap",
          margin: "6px 0 8px", fontSize: "11px", fontWeight: "700",
        }}>
          <span style={{
            padding: "3px 8px", borderRadius: "6px",
            background: ctaStatus.tone === "pass"
              ? "rgba(16, 185, 129, 0.15)" : "rgba(245, 158, 11, 0.12)",
            border: `1px solid ${ctaStatus.tone === "pass"
              ? "rgba(16, 185, 129, 0.35)" : "rgba(245, 158, 11, 0.35)"}`,
            color: ctaStatus.tone === "pass" ? "var(--pass)" : "#fcd34d",
          }}>
            {ctaStatus.label}
          </span>
          {ctaStatus.conflictText && (
            <span data-testid="cta-conflict-note" style={{ color: "var(--must-fix)", fontWeight: "600" }}>
              {ctaStatus.conflictText}
            </span>
          )}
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
    </div>
  );
}

export default function ReportFindingsSection({
  reportData,
  reportIsDegraded = false,
  degradedCount = 0,
  unavailableNames = [],
  aiSuggestionsSlot = null,
}) {
  const issues = visibleIssues(reportData.findings);
  const mustFixIssues = issues.filter((f) => f.severity === "MUST_FIX");
  const toCheckIssues = issues.filter((f) => f.severity === "RECOMMENDED");

  return (
    <>
      <div className="glass-panel" data-testid="findings-card" style={{ padding: "24px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "20px" }}>
          <h3 style={{ fontSize: "16px", fontWeight: "700" }}>What to fix before posting</h3>
          <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
            {issues.length} {issues.length === 1 ? "item" : "items"}
          </span>
        </div>

        {issues.length === 0 ? (
          <div style={{ padding: "36px 20px", textAlign: "center" }}>
            <CheckCircle2 size={32} color="var(--pass)" style={{ margin: "0 auto 8px" }} />
            <p style={{ fontSize: "14px", fontWeight: "700", color: "#fff" }}>{NO_ISSUES_TEXT}</p>
            <p data-testid="findings-empty-detail" style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "4px" }}>
              The checks that ran found no issues.
            </p>
            {reportIsDegraded && (
              <p data-testid="findings-empty-degraded-note" style={{ fontSize: "12px", color: "#fcd34d", marginTop: "6px" }}>
                {degradedCount === 1 ? "1 check did not run" : `${degradedCount} checks did not run`}
                {unavailableNames.length > 0 ? ` (${unavailableNames.join(", ")})` : ""}. Results are partial.
              </p>
            )}
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
            {mustFixIssues.length > 0 && (
              <div data-testid="findings-group-must-fix" style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                <div style={{ fontSize: "12px", fontWeight: "700", color: "var(--must-fix)", letterSpacing: "0.02em" }}>
                  Must fix ({mustFixIssues.length})
                </div>
                {mustFixIssues.map((f) => (
                  <FindingCard key={f.id} f={f} ctaVerdict={reportData.ctaVerdict} />
                ))}
              </div>
            )}
            {toCheckIssues.length > 0 && (
              <div data-testid="findings-group-to-check" style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                <div style={{ fontSize: "12px", fontWeight: "700", color: "var(--recommended)", letterSpacing: "0.02em" }}>
                  To check ({toCheckIssues.length})
                </div>
                {toCheckIssues.map((f) => (
                  <FindingCard key={f.id} f={f} ctaVerdict={reportData.ctaVerdict} />
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {aiSuggestionsSlot}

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
          <>
            <div
              data-testid="technical-quality-summary"
              style={{
                marginBottom: "14px",
                display: "flex",
                flexWrap: "wrap",
                gap: "8px",
              }}
            >
              {buildQualitySummaryItems(reportData.quality.metrics).map((item) => {
                const st = SUMMARY_PILL_STYLES[item.key] || SUMMARY_PILL_STYLES["not rated"];
                return (
                  <span
                    key={item.key}
                    data-testid={`quality-summary-badge-${item.key.replace(/\s+/g, "-")}`}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "6px",
                      padding: "4px 10px",
                      borderRadius: "999px",
                      fontSize: "11px",
                      fontWeight: "700",
                      background: st.bg,
                      border: `1px solid ${st.border}`,
                      color: st.color,
                    }}
                  >
                    <span aria-hidden="true" style={{ width: "6px", height: "6px", borderRadius: "50%", background: st.dot }} />
                    {item.count} {item.label}
                  </span>
                );
              })}
            </div>
            <div className="technical-quality-grid" data-testid="technical-quality-grid">
              {sortMetricsWorstFirst(reportData.quality.metrics).map(metric => {
                const pill = qualityMetricPill(metric);
                const ratingKey = normalizedRating(metric);
                const filledSteps = RATING_STEPS[ratingKey] || 0;
                const fillColor = RATING_COLORS[ratingKey] || "var(--text-muted)";
                return (
                  <div
                    key={metric.id}
                    data-testid="quality-metric"
                    data-rating={ratingKey}
                    style={{
                      display: "flex",
                      flexDirection: "column",
                      justifyContent: "space-between",
                      gap: "10px",
                      padding: "14px 16px",
                      borderRadius: "10px",
                      background: "rgba(0,0,0,0.3)",
                      border: "1px solid var(--border-subtle)",
                      minWidth: 0,
                    }}
                  >
                    <div>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px" }}>
                        <span data-testid="quality-metric-name" style={{ fontSize: "13px", fontWeight: "700", color: "#fff", minWidth: 0, overflowWrap: "anywhere" }}>
                          {metric.label}
                        </span>
                        <span data-testid="quality-metric-pill-cell" style={{ flexShrink: 0 }}>
                          <span data-testid="quality-metric-pill" className={`badge ${pill.badge}`} style={{ fontSize: "10px", padding: "2px 8px", whiteSpace: "nowrap" }}>
                            {pill.text}
                          </span>
                        </span>
                      </div>

                      <div
                        data-testid="quality-metric-meter"
                        data-filled={filledSteps}
                        aria-label={`${metric.label}: ${ratingKey}`}
                        style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "4px", marginTop: "10px" }}
                      >
                        {[1, 2, 3, 4].map((step) => (
                          <span
                            key={step}
                            style={{
                              height: "5px",
                              borderRadius: "999px",
                              background: step <= filledSteps ? fillColor : "rgba(255,255,255,0.08)",
                            }}
                          />
                        ))}
                      </div>

                      {metric.detail && (
                        <p data-testid="quality-metric-detail" style={{ marginTop: "10px", fontSize: "12px", color: "var(--text-secondary)", lineHeight: 1.45 }}>
                          {metric.detail}
                        </p>
                      )}
                    </div>

                    <div
                      data-testid="quality-metric-value"
                      style={{
                        fontSize: "11px",
                        color: "var(--text-muted)",
                        fontFamily: "var(--font-mono)",
                        paddingTop: "8px",
                        borderTop: "1px solid rgba(255,255,255,0.06)",
                      }}
                    >
                      {metric.value === null || metric.value === undefined
                        ? "not measured"
                        : `${metric.value}${metric.unit ? ` ${metric.unit}` : ""}`}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <div style={{ fontSize: "12px", color: "var(--text-secondary)" }}>Not measured</div>
        )}
      </div>
    </>
  );
}

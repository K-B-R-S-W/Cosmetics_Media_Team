"use client";

import { AlertCircle, AlertTriangle, CheckCircle2, CircleHelp, GitCompareArrows, PlusCircle } from "lucide-react";
import FindingImage from "./FindingImage";

const RESULTS = {
  still_there: { label: "Still there", icon: AlertCircle, color: "#fca5a5", rgb: "239, 68, 68" },
  new: { label: "New", icon: PlusCircle, color: "#fdba74", rgb: "249, 115, 22" },
  please_check: { label: "Please check", icon: CircleHelp, color: "#fcd34d", rgb: "245, 158, 11" },
  fixed: { label: "Fixed", icon: CheckCircle2, color: "#6ee7b7", rgb: "16, 185, 129" },
};
const ORDER = ["still_there", "new", "please_check", "fixed"];

const chipStyle = (view) => ({
  display: "inline-flex", alignItems: "center", gap: "6px", padding: "4px 10px", borderRadius: "7px",
  fontSize: "12px", fontWeight: "700", whiteSpace: "nowrap", color: view.color,
  background: `rgba(${view.rgb}, 0.14)`, border: `1px solid rgba(${view.rgb}, 0.35)`,
});

function Side({ label, issue, empty, tone }) {
  return (
    <div
      data-testid="recheck-side"
      style={{
        minWidth: 0, padding: "12px", borderRadius: "9px", overflowWrap: "anywhere",
        background: "rgba(255,255,255,0.02)",
        border: `1px solid ${tone ? `rgba(${tone.rgb}, 0.35)` : "var(--border-subtle)"}`,
      }}
    >
      <p style={{ marginBottom: "8px", fontSize: "11px", fontWeight: "700", color: "var(--text-muted)" }}>{label}</p>
      {issue ? (
        <div style={{ display: "flex", gap: "12px", alignItems: "flex-start" }}>
          {issue.image && <FindingImage src={issue.image} title={`${label}: ${issue.title}`} timestamp={issue.timestamp} />}
          <div style={{ minWidth: 0 }}>
            <p style={{ marginBottom: "4px", fontSize: "11px", color: "var(--text-muted)" }}>
              {issue.severity === "MUST_FIX" ? "Must fix" : "To check"} · {issue.timestamp || "Whole video"}
            </p>
            <h4 style={{ marginBottom: "4px", fontSize: "13px", fontWeight: "700", color: "#fff" }}>{issue.title}</h4>
            <p style={{ fontSize: "12px", lineHeight: 1.5, color: "var(--text-secondary)" }}>{issue.description}</p>
          </div>
        </div>
      ) : (
        <p style={{ fontSize: "12px", lineHeight: 1.5, color: tone ? tone.color : "var(--text-secondary)" }}>{empty}</p>
      )}
    </div>
  );
}

/** The versions of this video, and what changed since the earlier one. */
export default function RecheckComparison({ versions, recheck, currentJobId, onOpenVersion }) {
  if (versions.length < 2 && !recheck) return null;
  const versionOf = (jobId) => versions.find((row) => row.jobId === jobId)?.version;
  const base = recheck?.baseVersion;
  const current = recheck?.version;

  return (
    <section className="glass-panel" data-testid="recheck-comparison" aria-label="Versions of this video" style={{ padding: "22px", marginBottom: "24px" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "12px" }}>
        <h3 style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "16px", fontWeight: "700" }}>
          <GitCompareArrows size={18} color="var(--accent-pink)" aria-hidden="true" />
          {recheck ? `Changes since version ${base ?? "before"}` : "Versions of this video"}
        </h3>
        {versions.length > 1 && (
          <div role="group" aria-label="Open a version" style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
            {versions.map((row) => {
              const isCurrent = row.jobId === currentJobId;
              return (
                <button
                  key={row.jobId}
                  type="button"
                  data-testid="version-tab"
                  aria-current={isCurrent ? "true" : undefined}
                  aria-label={`Version ${row.version}${isCurrent ? ", shown now" : ""}`}
                  onClick={() => { if (!isCurrent) onOpenVersion(row.jobId); }}
                  style={{
                    minWidth: "40px", padding: "6px 12px", borderRadius: "8px", fontSize: "12px", fontWeight: "700",
                    cursor: isCurrent ? "default" : "pointer", color: isCurrent ? "#fff" : "var(--text-secondary)",
                    background: isCurrent ? "rgba(var(--accent-rgb), 0.25)" : "rgba(255,255,255,0.04)",
                    border: `1px solid ${isCurrent ? "var(--accent-pink)" : "var(--border-subtle)"}`,
                  }}
                >
                  V{row.version}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {recheck && recheck.status !== "compared" && (
        <p data-testid="recheck-unavailable" style={{ display: "flex", gap: "8px", marginTop: "14px", fontSize: "13px", color: "#fcd34d" }}>
          <AlertTriangle size={16} style={{ flexShrink: 0 }} aria-hidden="true" />
          The comparison did not run{recheck.reason ? `: ${recheck.reason}` : "."} The report below is complete.
        </p>
      )}

      {recheck && recheck.status === "compared" && (
        <>
          <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginTop: "14px" }}>
            {ORDER.map((result) => {
              const view = RESULTS[result];
              return (
                <span key={result} data-testid={`recheck-count-${result}`} style={chipStyle(view)}>
                  <view.icon size={13} aria-hidden="true" /> {view.label}: {recheck.counts[result]}
                </span>
              );
            })}
          </div>
          {recheck.counts.please_check > 0 && (
            <p style={{ marginTop: "10px", fontSize: "12px", color: "var(--text-muted)" }}>
              &quot;Please check&quot; means it was not found this time, but the check could not prove it is fixed. It does not change the verdict.
            </p>
          )}
          {recheck.items.length === 0 && (
            <p data-testid="recheck-empty" style={{ marginTop: "14px", fontSize: "13px", color: "var(--text-secondary)" }}>
              Version {base} had no issues to compare, and no new ones were found.
            </p>
          )}
          <div style={{ display: "flex", flexDirection: "column", gap: "14px", marginTop: "16px" }}>
            {recheck.items.map((item) => {
              const view = RESULTS[item.result];
              return (
                <div key={item.id} data-testid="recheck-item" data-result={item.result} style={{ padding: "14px", borderRadius: "10px", background: "rgba(0,0,0,0.3)", border: "1px solid var(--border-subtle)" }}>
                  <span style={{ ...chipStyle(view), marginBottom: "10px" }}>
                    <view.icon size={13} aria-hidden="true" /> {view.label}
                  </span>
                  <div className="recheck-pair">
                    <Side
                      label={`Version ${versionOf(item.beforeJobId) ?? base}`}
                      issue={item.before}
                      empty={`Not in version ${base}.`}
                    />
                    <Side label={`Version ${current}`} issue={item.after} empty={item.note} tone={view} />
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}

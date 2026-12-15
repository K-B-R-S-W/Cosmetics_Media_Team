"use client";

import { createPortal } from "react-dom";
import { AlertTriangle } from "lucide-react";
import { startedByLabel } from "../analyzerHelpers";

export default function AnalyzerDialogs({
  stopTarget,
  stoppingJobId,
  onCancelStop,
  onConfirmStop,
  duplicatePrompt,
  onCancelDuplicate,
  onRunDuplicateAnyway,
  onWatchDuplicateJob,
}) {
  if (typeof document === "undefined") return null;

  return (
    <>
      {stopTarget && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Stop running analysis"
          data-testid="stop-job-dialog"
          style={{ position: "fixed", inset: 0, zIndex: 10000, background: "rgba(0,0,0,0.65)", display: "flex", alignItems: "center", justifyContent: "center", padding: "20px" }}
        >
          <div className="glass-panel" style={{ maxWidth: "460px", width: "100%", padding: "24px", background: "#12121a" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "10px" }}>
              <AlertTriangle size={20} color="var(--must-fix)" />
              <h3 style={{ fontSize: "16px", fontWeight: "800" }}>Stop analysis?</h3>
            </div>
            <p data-testid="stop-job-message" style={{ fontSize: "13px", color: "var(--text-secondary)", lineHeight: 1.55, overflowWrap: "anywhere" }}>
              Stop {stopTarget.filename}{stopTarget.startedByMe ? "" : ` started by ${startedByLabel(stopTarget.startedBy)}`}?
            </p>
            <p style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "6px" }}>
              Completed work for this job will be discarded.
            </p>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px", marginTop: "20px" }}>
              <button
                type="button"
                data-testid="stop-job-cancel"
                onClick={onCancelStop}
                disabled={Boolean(stoppingJobId)}
                style={{ padding: "8px 14px", borderRadius: "8px", border: "1px solid var(--border-subtle)", background: "transparent", color: "var(--text-secondary)", cursor: "pointer", fontSize: "12px", fontWeight: "700" }}
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="stop-job-confirm"
                onClick={onConfirmStop}
                disabled={Boolean(stoppingJobId)}
                style={{ padding: "8px 14px", borderRadius: "8px", border: "none", background: "linear-gradient(135deg, #ef4444, #dc2626)", color: "#fff", cursor: stoppingJobId ? "wait" : "pointer", fontSize: "12px", fontWeight: "700", opacity: stoppingJobId ? 0.7 : 1 }}
              >
                {stoppingJobId ? "Stopping…" : "Stop job"}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {duplicatePrompt && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Video already being analysed"
          data-testid="duplicate-job-dialog"
          style={{ position: "fixed", inset: 0, zIndex: 10000, background: "rgba(0,0,0,0.65)", display: "flex", alignItems: "center", justifyContent: "center", padding: "20px" }}
        >
          <div className="glass-panel" style={{ maxWidth: "480px", width: "100%", padding: "24px", background: "#12121a" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "10px" }}>
              <AlertTriangle size={20} color="var(--recommended)" />
              <h3 style={{ fontSize: "16px", fontWeight: "800" }}>This video is already running</h3>
            </div>
            <p data-testid="duplicate-job-message" style={{ fontSize: "13px", color: "var(--text-secondary)", lineHeight: 1.55, overflowWrap: "anywhere" }}>
              <strong style={{ color: "#fff" }}>{duplicatePrompt.filename}</strong> is already being analysed by{" "}
              <span title={duplicatePrompt.startedBy} style={{ color: "#fff", fontWeight: "700" }}>
                {startedByLabel(duplicatePrompt.startedBy)}
              </span>
              .
            </p>
            <p style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "6px" }}>
              Running it again starts a second paid analysis of the same file.
            </p>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px", marginTop: "20px", flexWrap: "wrap" }}>
              <button
                type="button"
                data-testid="duplicate-cancel"
                onClick={onCancelDuplicate}
                style={{ padding: "8px 14px", borderRadius: "8px", border: "1px solid var(--border-subtle)", background: "transparent", color: "var(--text-secondary)", cursor: "pointer", fontSize: "12px", fontWeight: "700" }}
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="duplicate-run-anyway"
                onClick={onRunDuplicateAnyway}
                style={{ padding: "8px 14px", borderRadius: "8px", border: "1px solid var(--border-subtle)", background: "rgba(255,255,255,0.05)", color: "#fff", cursor: "pointer", fontSize: "12px", fontWeight: "700" }}
              >
                Run anyway
              </button>
              <button
                type="button"
                data-testid="duplicate-open"
                onClick={onWatchDuplicateJob}
                style={{ padding: "8px 14px", borderRadius: "8px", border: "none", background: "linear-gradient(135deg, var(--accent-fill), var(--accent-deep))", color: "#fff", cursor: "pointer", fontSize: "12px", fontWeight: "700" }}
              >
                Open it
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}

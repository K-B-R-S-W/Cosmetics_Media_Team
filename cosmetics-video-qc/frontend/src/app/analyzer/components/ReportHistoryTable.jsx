"use client";

import { AlertCircle, CheckCircle2, CircleDashed, CircleHelp, History, RefreshCw, UploadCloud } from "lucide-react";
import { verdictTone } from "@/lib/reportMapping";
import { canRecheck } from "@/lib/videoVersions";
import { formatHistoryStatus } from "../analyzerHelpers";

export default function ReportHistoryTable({
  columns,
  historyJobs,
  historyLoading,
  historyError,
  historyCursor,
  historyLoadingMore,
  renderByCell,
  onRefresh,
  onOpenReport,
  onLoadMore,
  onRecheck,
}) {
  return (
    <div className="glass-panel" data-testid="history-card" style={{ padding: "22px" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", marginBottom: "14px", flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <History size={18} color="var(--accent-pink)" />
          <h3 style={{ fontSize: "16px", fontWeight: "700" }}>History</h3>
          <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
            {historyLoading ? "loading…" : `${historyJobs.length}${historyCursor ? "+" : ""} saved report${historyJobs.length === 1 && !historyCursor ? "" : "s"}`}
          </span>
        </div>
        <button
          onClick={onRefresh}
          style={{
            display: "flex", alignItems: "center", gap: "6px",
            padding: "6px 12px", borderRadius: "8px", fontSize: "11px", fontWeight: "700",
            background: "rgba(255,255,255,0.04)", border: "1px solid var(--border-subtle)",
            color: "var(--text-secondary)", cursor: "pointer",
          }}
        >
          <RefreshCw size={12} /> Refresh
        </button>
      </div>

      {historyError && (
        <p style={{ fontSize: "12px", color: "var(--must-fix)" }}>{historyError}</p>
      )}
      {!historyLoading && !historyError && historyJobs.length === 0 && (
        <p style={{ fontSize: "12px", color: "var(--text-muted)" }}>No saved reports yet.</p>
      )}

      {historyJobs.length > 0 && (
        <div
          data-testid="history-scroll"
          className="history-scroll-box"
          style={{ overflowX: "auto", overflowY: "auto", maxHeight: "600px" }}
        >
          <table data-testid="history-table" className="history-table">
            <colgroup>
              <col className="history-col-date" />
              <col />
              <col className="history-col-by" />
              <col className="history-col-status" />
              <col className="history-col-verdict" />
              <col className="history-col-mustfix" />
              <col className="history-col-recheck" />
            </colgroup>
            <thead>
              <tr>
                {columns.map((label) => (
                  <th key={label} scope="col" style={label === "MUST-FIX" ? { textAlign: "center" } : undefined}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {historyJobs.map((job) => {
                const tone = verdictTone(job.verdictView.tone);
                const toneColor = job.verdictView.tone === "fail" ? "#fca5a5" : tone.color;
                const VerdictIcon = job.verdictView.tone === "pass"
                  ? CheckCircle2
                  : job.verdictView.tone === "warn"
                  ? CircleDashed
                  : job.verdictView.tone === "fail"
                  ? AlertCircle
                  : CircleHelp;
                return (
                  <tr
                    key={job.id || job.jobId}
                    onClick={() => onOpenReport(job.jobId)}
                    style={{
                      cursor: job.jobId ? "pointer" : "default",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <td className="history-num" style={{ whiteSpace: "nowrap" }}>{job.date}</td>
                    <td data-testid="history-file-cell" style={{ minWidth: 0 }}>
                      <span className="history-file-line">
                        <span className="history-file-name" title={job.filename}>{job.filename}</span>
                        {job.version > 1 && (
                          <span className="version-badge" data-testid="history-version-badge" title={`Version ${job.version} of this video`}>
                            V{job.version}
                          </span>
                        )}
                      </span>
                      {!job.hasPdf && (
                        <span className="history-file-note">PDF not generated</span>
                      )}
                    </td>
                    {renderByCell(job)}
                    <td data-testid="history-status-cell">
                      <span className="history-status" data-status={job.status}>
                        <span
                          aria-hidden="true"
                          className="history-status-dot"
                          style={{
                            background: job.status === "completed"
                              ? "var(--pass)"
                              : job.status === "degraded"
                              ? "var(--recommended)"
                              : job.status === "failed"
                              ? "var(--must-fix)"
                              : "var(--text-muted)",
                          }}
                        />
                        <span style={{
                          color: job.status === "completed"
                            ? "var(--pass)"
                            : job.status === "degraded"
                            ? "var(--recommended)"
                            : job.status === "failed"
                            ? "var(--must-fix)"
                            : "var(--text-secondary)",
                        }}>
                          {formatHistoryStatus(job.status)}
                        </span>
                      </span>
                    </td>
                    <td>
                      <span
                        data-testid="history-verdict-badge"
                        className="history-verdict"
                        data-tone={job.verdictView.tone}
                        style={{
                          background: tone.background,
                          color: toneColor,
                          borderColor: tone.border,
                        }}
                      >
                        <VerdictIcon size={12} aria-hidden="true" style={{ flex: "0 0 auto" }} />
                        <span>{job.verdictView.label}</span>
                      </span>
                    </td>
                    <td style={{ textAlign: "center" }}>
                      <span
                        data-testid="history-mustfix-pill"
                        className="history-mustfix"
                        data-positive={job.mustFixCount > 0 ? "true" : "false"}
                        style={{
                          background: job.mustFixCount > 0 ? "rgba(239, 68, 68, 0.15)" : "rgba(148, 163, 184, 0.12)",
                          borderColor: job.mustFixCount > 0 ? "rgba(239, 68, 68, 0.35)" : "rgba(148, 163, 184, 0.25)",
                        }}
                      >
                        {job.mustFixCount}
                      </span>
                    </td>
                    <td>
                      {job.jobId && canRecheck(job.verdict) && (
                        <button
                          type="button"
                          className="history-recheck"
                          data-testid="history-recheck-button"
                          aria-label={`Upload version ${job.version + 1} of ${job.filename}`}
                          onClick={(event) => {
                            event.stopPropagation(); // the row itself opens the report
                            onRecheck(job.jobId);
                          }}
                        >
                          <UploadCloud size={12} aria-hidden="true" />
                          Upload V{job.version + 1}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!historyLoading && historyCursor && (
            <div style={{ display: "flex", justifyContent: "center", marginTop: "12px", paddingBottom: "4px" }}>
              <button
                onClick={onLoadMore}
                disabled={historyLoadingMore}
                data-testid="history-load-more"
                style={{
                  padding: "7px 14px", borderRadius: "8px", fontSize: "11px", fontWeight: "700",
                  background: "rgba(255,255,255,0.04)", border: "1px solid var(--border-subtle)",
                  color: "var(--text-secondary)",
                  cursor: historyLoadingMore ? "wait" : "pointer",
                }}
              >
                {historyLoadingMore ? "Loading…" : "Load older"}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

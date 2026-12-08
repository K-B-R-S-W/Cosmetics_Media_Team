"use client";

import { Eye, Loader2, Square } from "lucide-react";
import { mapStageNameToIndex } from "@/lib/analyzerStages";
import { formatHistoryPlatforms } from "@/lib/historyList";
import { formatJobElapsed, startedByLabel } from "../analyzerHelpers";

export default function ActiveJobsBanner({
  bannerJobs,
  visibleBannerJobs,
  stages,
  stoppingJobId,
  onWatchJob,
  onRequestStopJob,
}) {
  if (visibleBannerJobs.length === 0) return null;

  return (
    <div
      className="glass-panel"
      role="status"
      aria-live="polite"
      data-testid="active-jobs-card"
      style={{ padding: "18px 20px", marginBottom: "20px", minWidth: 0 }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "12px", flexWrap: "wrap" }}>
        <Loader2 size={18} color="var(--accent-pink)" className="animate-spin" />
        <h3 style={{ fontSize: "15px", fontWeight: "700" }}>Running now</h3>
        <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
          {bannerJobs.length} active job{bannerJobs.length === 1 ? "" : "s"} · visible to the whole team
        </span>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: "10px", minWidth: 0 }}>
        {visibleBannerJobs.map((job) => (
          <div
            key={job.jobId}
            data-testid="active-job-row"
            style={{
              display: "flex", alignItems: "center", justifyContent: "space-between",
              gap: "10px 14px", flexWrap: "wrap", minWidth: 0,
              padding: "12px 14px", borderRadius: "10px",
              background: "rgba(0,0,0,0.22)", border: "1px solid var(--border-subtle)",
            }}
          >
            <div style={{ flex: "1 1 220px", minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 }}>
                <span data-testid="active-job-file" style={{ fontSize: "13px", fontWeight: "700", color: "#fff", overflowWrap: "anywhere", minWidth: 0 }}>
                  {job.filename}
                </span>
                {job.stalled && (
                  <span
                    data-testid="active-job-stalled"
                    title="No recent heartbeat from the worker for this job"
                    style={{
                      padding: "2px 7px", borderRadius: "6px", fontSize: "10px", fontWeight: "700",
                      background: "rgba(245, 158, 11, 0.16)", border: "1px solid rgba(245, 158, 11, 0.45)",
                      color: "var(--recommended)", whiteSpace: "nowrap",
                    }}
                  >
                    stalled?
                  </span>
                )}
                {job.statusLabel && (
                  <span
                    data-testid="active-job-recovering"
                    title="A previous worker stopped; another is recovering this job"
                    style={{
                      padding: "2px 7px", borderRadius: "6px", fontSize: "10px", fontWeight: "700",
                      background: "rgba(148, 163, 184, 0.18)", border: "1px solid rgba(148, 163, 184, 0.45)",
                      color: "var(--text-secondary)", whiteSpace: "nowrap",
                    }}
                  >
                    {job.statusLabel}
                  </span>
                )}
              </div>
              <div style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "4px", lineHeight: 1.5, overflowWrap: "anywhere" }}>
                started by{" "}
                <span data-testid="active-job-started-by" title={job.startedBy} style={{ color: "var(--text-secondary)", fontWeight: "600" }}>
                  {startedByLabel(job.startedBy)}
                </span>
                {" · "}
                <span data-testid="active-job-platforms">{formatHistoryPlatforms(job.targetPlatforms)}</span>
                {" · "}
                <span data-testid="active-job-stage">
                  {stages[mapStageNameToIndex(job.currentStage)]} · {Math.round(Number(job.progressPct) || 0)}%
                </span>
                {" · "}
                <span data-testid="active-job-elapsed" title={job.startedAt || job.createdAt || ""}>
                  {formatJobElapsed(job.startedAt || job.createdAt)}
                </span>
              </div>
            </div>
            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", flexShrink: 0, marginLeft: "auto", maxWidth: "100%" }}>
              <button
                type="button"
                data-testid="active-job-watch"
                aria-label={`Watch ${job.filename}`}
                onClick={() => onWatchJob(job)}
                style={{
                  display: "flex", alignItems: "center", gap: "6px",
                  padding: "7px 13px", borderRadius: "8px", fontSize: "11px", fontWeight: "700",
                  background: "rgba(244, 63, 94, 0.15)", border: "1px solid var(--accent-pink)",
                  color: "#fff", cursor: "pointer",
                }}
              >
                <Eye size={13} /> Watch
              </button>
              <button
                type="button"
                data-testid="active-job-stop"
                aria-label={`Stop ${job.filename}`}
                disabled={stoppingJobId === job.jobId}
                onClick={() => onRequestStopJob(job)}
                style={{
                  display: "flex", alignItems: "center", gap: "6px",
                  padding: "7px 13px", borderRadius: "8px", fontSize: "11px", fontWeight: "700",
                  background: "rgba(239, 68, 68, 0.14)", border: "1px solid rgba(239, 68, 68, 0.55)",
                  color: "#fca5a5", cursor: stoppingJobId === job.jobId ? "not-allowed" : "pointer",
                  opacity: stoppingJobId === job.jobId ? 0.65 : 1,
                }}
              >
                <Square size={11} fill="currentColor" /> Stop
              </button>
            </div>
          </div>
        ))}
        {bannerJobs.length > visibleBannerJobs.length && (
          <span data-testid="active-jobs-more" style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "600" }}>
            +{bannerJobs.length - visibleBannerJobs.length} more
          </span>
        )}
      </div>
    </div>
  );
}

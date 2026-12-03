"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Info, Loader2 } from "lucide-react";

import {
  STALLED_SCRAPER_MESSAGE,
  competitorScanProgress,
  elapsedSeconds,
  formatElapsed,
} from "@/lib/competitorProgress";
import { STARTING_NOTE_TEXT, shouldShowStartingNote } from "@/lib/onDemandWorker";

export default function CompetitorScanProgressCard({
  scan,
  onDemandWorker = false,
  queuedSince = null,
  stopMessage = null,
}) {
  const [now, setNow] = useState(() => Date.now());

  const status = String(scan?.status || "").toLowerCase();
  const active = status === "queued" || status === "running";

  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);

  if (!active) return null;

  const progress = competitorScanProgress(scan);
  if (!progress) return null;

  const determinate = progress.percent !== null;
  const elapsed = formatElapsed(elapsedSeconds(scan, now));
  const stalled = Boolean(scan?.workerStalled);
  const showStarting = !stalled && shouldShowStartingNote({
    enabled: onDemandWorker,
    queued: status === "queued",
    since: queuedSince || scan?.startedAt,
    now,
  });

  const ariaProps = determinate
    ? { "aria-valuenow": progress.percent, "aria-valuemin": 0, "aria-valuemax": 100 }
    : { "aria-valuetext": `${progress.label}: progress not known yet` };

  const defaultDetail = progress.isFollowers
    ? (status === "queued"
      ? "Waiting for the worker to start refreshing follower counts."
      : "The worker is refreshing competitor follower counts. Updates appear once it finishes.")
    : (status === "queued"
      ? "Waiting for the worker to start scanning competitor profiles."
      : "The worker is scanning competitor profiles. New posts appear as soon as it finishes.");

  const showStopNotice = !stalled && (Boolean(stopMessage) || progress.stopping);

  return (
    <div
      className="tr-notice"
      role="status"
      data-testid="competitor-scan-progress"
      data-state={progress.phase}
      data-run-type={progress.isFollowers ? "profiles" : "posts"}
      data-indeterminate={determinate ? "false" : "true"}
      style={{ marginBottom: "16px" }}
    >
      <div className="tr-progress-card">
        <div className="tr-progress-head">
          <span className="tr-progress-title">
            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            <span aria-live="polite" data-testid="competitor-scan-phase">
              {progress.title}
            </span>
          </span>
          {elapsed ? (
            <span className="tr-progress-elapsed" data-testid="competitor-scan-elapsed">
              {elapsed} elapsed
            </span>
          ) : null}
        </div>

        <ol className="tr-progress-steps" aria-label="Scan phases">
          {progress.steps.map((step) => (
            <li
              key={step.key}
              className="tr-progress-step"
              data-step={step.key}
              data-step-state={step.state}
            >
              <span className="tr-progress-step-dot" aria-hidden="true" />
              {step.label}
            </li>
          ))}
        </ol>

        <div
          className="tr-progress-track"
          role="progressbar"
          aria-label="Scan progress"
          data-indeterminate={determinate ? "false" : "true"}
          {...ariaProps}
        >
          <div
            className="tr-progress-fill"
            style={determinate ? { width: `${progress.percent}%` } : undefined}
          />
        </div>

        <div className="tr-progress-detail">
          {stalled ? (
            <span
              data-testid="competitor-scan-stalled"
              style={{ display: "inline-flex", alignItems: "center", gap: "6px", color: "#fbbf24" }}
            >
              <AlertTriangle size={14} aria-hidden="true" />
              <span>{STALLED_SCRAPER_MESSAGE}</span>
            </span>
          ) : showStopNotice ? (
            <span
              data-testid="stop-scan-state"
              style={{ color: "#fcd34d", fontWeight: 600 }}
            >
              {stopMessage || progress.stoppingText}
            </span>
          ) : showStarting ? (
            <span
              data-testid="starting-note"
              style={{ display: "inline-flex", alignItems: "center", gap: "6px", color: "#93c5fd" }}
            >
              <Info size={14} aria-hidden="true" />
              <span>{STARTING_NOTE_TEXT}</span>
            </span>
          ) : (
            <span data-testid="competitor-scan-detail">
              {progress.currentLabel ? `Current: ${progress.currentLabel}` : defaultDetail}
            </span>
          )}

          {progress.countText ? (
            <span data-testid="competitor-scan-count">{progress.countText}</span>
          ) : null}

          {showStopNotice && progress.currentLabel ? (
            <span data-testid="competitor-scan-label">{progress.currentLabel}</span>
          ) : null}

          {determinate ? (
            <strong data-testid="competitor-scan-percent">{progress.percent}%</strong>
          ) : null}
        </div>
      </div>
    </div>
  );
}

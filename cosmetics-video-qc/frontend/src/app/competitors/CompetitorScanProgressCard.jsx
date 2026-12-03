"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Info } from "lucide-react";

import {
  STALLED_SCRAPER_MESSAGE,
  competitorScanProgress,
  elapsedSeconds,
  formatElapsed,
} from "@/lib/competitorProgress";
import { STARTING_NOTE_TEXT, shouldShowStartingNote } from "@/lib/onDemandWorker";
import ProgressCardFrame from "./ProgressCardFrame";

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

  const elapsed = formatElapsed(elapsedSeconds(scan, now));
  const stalled = Boolean(scan?.workerStalled);
  const showStarting = !stalled && shouldShowStartingNote({
    enabled: onDemandWorker,
    queued: status === "queued",
    since: queuedSince || scan?.startedAt,
    now,
  });

  const defaultDetail = progress.isFollowers
    ? (status === "queued"
      ? "Waiting for the worker to start refreshing follower counts."
      : "The worker is refreshing competitor follower counts. Updates appear once it finishes.")
    : (status === "queued"
      ? "Waiting for the worker to start scanning competitor profiles."
      : "The worker is scanning competitor profiles. New posts appear as soon as it finishes.");

  const showStopNotice = !stalled && (Boolean(stopMessage) || progress.stopping);

  const detailContent = stalled ? (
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
  );

  return (
    <ProgressCardFrame
      testId="competitor-scan-progress"
      phase={progress.phase}
      runType={progress.isFollowers ? "profiles" : "posts"}
      title={progress.title}
      phaseTestId="competitor-scan-phase"
      elapsed={elapsed}
      elapsedTestId="competitor-scan-elapsed"
      steps={progress.steps}
      stepsLabel="Scan phases"
      barLabel="Scan progress"
      percent={progress.percent}
      percentTestId="competitor-scan-percent"
      detailContent={detailContent}
      countText={progress.countText}
      countTestId="competitor-scan-count"
      extraDetail={showStopNotice && progress.currentLabel ? (
        <span data-testid="competitor-scan-label">{progress.currentLabel}</span>
      ) : null}
    />
  );
}

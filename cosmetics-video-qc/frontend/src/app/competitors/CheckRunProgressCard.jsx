"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Info, Square } from "lucide-react";

import { checkRunProgressModel } from "@/lib/checkRunProgress";
import { elapsedSeconds, formatElapsed } from "@/lib/competitorProgress";
import { STARTING_NOTE_TEXT, shouldShowStartingNote } from "@/lib/onDemandWorker";
import ProgressCardFrame from "./ProgressCardFrame";

const DEFAULT_VISIBLE_ROWS = 3;

export default function CheckRunProgressCard({
  run,
  onDemandWorker = false,
  queuedSince = null,
  onRequestStop = null,
  stopDisabled = false,
  stopMessage = null,
}) {
  const [now, setNow] = useState(() => Date.now());
  const [showAllRows, setShowAllRows] = useState(false);
  const highWaterRef = useRef({ runId: null, percent: null });

  const status = String(run?.status || "").toLowerCase();
  const active = status === "queued" || status === "running";

  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);

  useEffect(() => {
    setShowAllRows(false);
    highWaterRef.current = { runId: run?.id || null, percent: null };
  }, [run?.id]);

  if (!active) return null;

  const prevPercent = highWaterRef.current.runId === (run?.id || null)
    ? highWaterRef.current.percent
    : null;
  const progress = checkRunProgressModel(run, { prevPercent });
  if (!progress) return null;

  if (progress.percent !== null) {
    highWaterRef.current = {
      runId: run?.id || null,
      percent: Math.max(prevPercent ?? 0, progress.percent),
    };
  }

  const elapsed = formatElapsed(elapsedSeconds(run, now));
  const showStarting = shouldShowStartingNote({
    enabled: onDemandWorker,
    queued: status === "queued",
    since: queuedSince || run?.started_at,
    now,
  });

  const detailContent = stopMessage ? (
    <span
      data-testid="stop-check-state"
      style={{ color: "#fcd34d", fontWeight: 600 }}
    >
      {stopMessage}
    </span>
  ) : showStarting ? (
    <span
      data-testid="check-starting-note"
      style={{ display: "inline-flex", alignItems: "center", gap: "6px", color: "#93c5fd" }}
    >
      <Info size={14} aria-hidden="true" />
      <span>{STARTING_NOTE_TEXT}</span>
    </span>
  ) : (
    <span data-testid="check-progress-detail">{progress.detailText}</span>
  );

  const allRows = progress.rows || [];
  const hasMoreRows = allRows.length > DEFAULT_VISIBLE_ROWS;
  const visibleRows = showAllRows ? allRows : allRows.slice(-DEFAULT_VISIBLE_ROWS);

  return (
    <ProgressCardFrame
      testId="check-run-progress"
      phase={progress.phase}
      title={progress.title}
      phaseTestId="check-progress-phase"
      elapsed={elapsed}
      elapsedTestId="check-progress-elapsed"
      steps={progress.steps}
      stepsLabel="Check progress phases"
      barLabel="Check progress"
      percent={progress.percent}
      percentTestId="check-progress-percent"
      detailContent={detailContent}
      countText={progress.countText}
      countTestId="check-progress-count"
    >
      {onRequestStop && (
        <div className="tr-progress-actions">
          <button
            type="button"
            onClick={onRequestStop}
            disabled={stopDisabled || Boolean(stopMessage)}
            data-testid="stop-check-button"
            style={{
              background: stopDisabled || stopMessage
                ? "rgba(255,255,255,0.06)"
                : "rgba(245, 158, 11, 0.14)",
              border: "1px solid rgba(245, 158, 11, 0.45)",
              color: stopDisabled || stopMessage ? "var(--text-muted)" : "#fcd34d",
              padding: "6px 12px",
              borderRadius: "8px",
              fontSize: "11px",
              fontWeight: "700",
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              cursor: stopDisabled || stopMessage ? "not-allowed" : "pointer",
              whiteSpace: "nowrap",
            }}
          >
            <Square size={12} aria-hidden="true" />
            <span>{stopMessage ? "Stopping…" : "Stop check"}</span>
          </button>
        </div>
      )}
      {allRows.length > 0 && (
        <div
          data-testid="check-progress-rows"
          style={{
            marginTop: "2px",
            paddingTop: "8px",
            borderTop: "1px solid var(--border-subtle)",
            display: "flex",
            flexDirection: "column",
            gap: "6px",
          }}
        >
          {visibleRows.map((item, idx) => {
            const failed = item.state === "failed";
            return (
              <div
                key={`${item.name}-${idx}`}
                data-testid="check-progress-row"
                data-state={item.state}
                style={{
                  display: "flex",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: "6px",
                  fontSize: "11px",
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    width: "6px",
                    height: "6px",
                    borderRadius: "50%",
                    background: failed ? "#fca5a5" : "#6ee7b7",
                    flex: "0 0 auto",
                  }}
                />
                <span style={{ fontWeight: 700, color: "#fff" }}>{item.name}</span>
                <span
                  style={{
                    fontSize: "10px",
                    fontWeight: 700,
                    padding: "1px 7px",
                    borderRadius: "999px",
                    border: "1px solid var(--border-subtle)",
                    background: "rgba(255,255,255,0.03)",
                    color: failed ? "#fca5a5" : "#6ee7b7",
                  }}
                >
                  {failed ? "Failed" : "Done"}
                </span>
                <span className="tr-outcome-chip">{item.adsKept} ads kept</span>
                <span className="tr-outcome-chip">{item.snapshots} snapshots</span>
              </div>
            );
          })}
          {hasMoreRows && (
            <button
              type="button"
              onClick={() => setShowAllRows((prev) => !prev)}
              aria-expanded={showAllRows}
              data-testid="check-progress-rows-toggle"
              style={{
                alignSelf: "flex-start",
                background: "transparent",
                border: 0,
                padding: "2px 0",
                color: "var(--text-secondary)",
                fontSize: "11px",
                fontWeight: 700,
                cursor: "pointer",
                display: "inline-flex",
                alignItems: "center",
                gap: "4px",
              }}
            >
              {showAllRows ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
              {showAllRows ? "Show fewer" : `Show all (${allRows.length})`}
            </button>
          )}
        </div>
      )}
    </ProgressCardFrame>
  );
}

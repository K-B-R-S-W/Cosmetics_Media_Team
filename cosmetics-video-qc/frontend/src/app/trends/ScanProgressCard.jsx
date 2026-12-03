"use client";

import { AlertTriangle, Info, Loader2 } from "lucide-react";

import PageNotice from "./PageNotice";
import { TR } from "./theme";
import { formatElapsed } from "@/lib/trends/progress.js";

/**
 * The live scan's progress card (A1).
 *
 * It replaces the one-sentence banner with a REAL progress report:
 *   * a phase stepper (Queued -> Starting worker -> Collecting -> Scoring -> Saving
 *     -> Done), with the current step marked in words as well as colour;
 *   * a determinate bar driven by the real percentage, or an INDETERMINATE bar when
 *     there is no honest number yet (migration 054 not applied, or before the first
 *     write) - never a fake percentage;
 *   * the collected line ("Collected 47 of up to 120 reels") and the elapsed time;
 *   * Cancel, for a queued scan only (nothing has been spent yet).
 *
 * `data-testid="trends-scan-banner"` and the `data-state` values are unchanged, so
 * every existing test keeps its meaning.
 */
export default function ScanProgressCard({
  progress,
  state,
  title,
  elapsedSec = null,
  onCancel = null,
  cancelBusy = false,
  wakeMessage = null,
  showBannerDetail = false,
  stalled = false,
  stalledMessage = null,
}) {
  if (!progress) return null;

  const percent = progress.percent;
  const determinate = percent !== null;
  const elapsed = formatElapsed(elapsedSec);
  // The bar's ARIA mirrors exactly what is drawn: a real value, or none at all.
  const ariaProps = determinate
    ? { "aria-valuenow": percent, "aria-valuemin": 0, "aria-valuemax": 100 }
    : { "aria-valuetext": `${progress.label}: progress not known yet` };
  // The real measurement line for the phase: "Collected 47 of up to 120 reels" or
  // "Saved 47 of 112 reels". Null before the worker has reported a count.
  const measureText = progress.savedText || progress.collectedText;
  const detail = showBannerDetail && wakeMessage
    ? wakeMessage
    : "The worker is scanning TikTok. New reels appear as soon as it finishes.";
  // A stalled or not-started scan is an inline notice, not a bare sentence. Both
  // use the page's one PageNotice component so the icon and alignment cannot drift.
  const inlineNotice = stalled
    ? { tone: "warn", icon: AlertTriangle, text: stalledMessage }
    : state === "not_started" && wakeMessage
      ? { tone: "info", icon: Info, text: wakeMessage }
      : null;

  return (
    <div
      className={TR.notice}
      role="status"
      data-testid="trends-scan-banner"
      data-state={state || progress.phase}
      data-indeterminate={determinate ? "false" : "true"}
    >
      <div className="tr-progress-card">
        <div className="tr-progress-head">
          <span className="tr-progress-title">
            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            <span aria-live="polite" data-testid="trends-scan-phase">
              {title || progress.label}
            </span>
          </span>
          {elapsed ? (
            <span className="tr-progress-elapsed" data-testid="trends-scan-elapsed">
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
            style={determinate ? { width: `${percent}%` } : undefined}
          />
        </div>

        <div className="tr-progress-detail">
          {/* The banner's own sentence for this state, so a QUEUED scan never claims
              the worker is scanning; a scan past the hard deadline says the worker
              stopped. The REAL measurement line follows once one exists. */}
          {inlineNotice ? (
            <PageNotice
              compact
              tone={inlineNotice.tone}
              icon={inlineNotice.icon}
              testId="trends-scan-detail"
            >
              {inlineNotice.text}
            </PageNotice>
          ) : (
            <span data-testid="trends-scan-detail">{detail}</span>
          )}
          {measureText ? (
            <span data-testid="trends-scan-collected">{measureText}</span>
          ) : null}
          {determinate ? <strong data-testid="trends-scan-percent">{percent}%</strong> : null}
        </div>

        {onCancel ? (
          <div className="tr-progress-actions">
            <button
              type="button"
              className={TR.smallButton}
              onClick={onCancel}
              disabled={cancelBusy}
              data-testid="trends-cancel-scan"
            >
              {cancelBusy ? "Cancelling..." : "Cancel scan"}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

"use client";

import { Loader2 } from "lucide-react";

export default function ProgressCardFrame({
  testId,
  phase,
  runType = undefined,
  title,
  phaseTestId,
  elapsed = null,
  elapsedTestId,
  steps = [],
  stepsLabel = "Scan phases",
  barLabel = "Scan progress",
  percent = null,
  percentTestId,
  detailContent,
  countText = null,
  countTestId,
  extraDetail = null,
  children = null,
}) {
  const determinate = percent !== null;
  const ariaProps = determinate
    ? { "aria-valuenow": percent, "aria-valuemin": 0, "aria-valuemax": 100 }
    : { "aria-valuetext": `${title}: progress not known yet` };

  return (
    <div
      className="tr-notice"
      role="status"
      data-testid={testId}
      data-state={phase}
      data-run-type={runType}
      data-indeterminate={determinate ? "false" : "true"}
      style={{ marginBottom: "16px" }}
    >
      <div className="tr-progress-card">
        <div className="tr-progress-head">
          <span className="tr-progress-title">
            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            <span aria-live="polite" data-testid={phaseTestId}>
              {title}
            </span>
          </span>
          {elapsed ? (
            <span className="tr-progress-elapsed" data-testid={elapsedTestId}>
              {elapsed} elapsed
            </span>
          ) : null}
        </div>

        <ol className="tr-progress-steps" aria-label={stepsLabel}>
          {steps.map((step) => (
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
          aria-label={barLabel}
          data-indeterminate={determinate ? "false" : "true"}
          {...ariaProps}
        >
          <div
            className="tr-progress-fill"
            style={determinate ? { width: `${percent}%` } : undefined}
          />
        </div>

        <div className="tr-progress-detail">
          {detailContent}

          {countText ? (
            <span data-testid={countTestId}>{countText}</span>
          ) : null}

          {extraDetail}

          {determinate ? (
            <strong data-testid={percentTestId}>{percent}%</strong>
          ) : null}
        </div>

        {children}
      </div>
    </div>
  );
}

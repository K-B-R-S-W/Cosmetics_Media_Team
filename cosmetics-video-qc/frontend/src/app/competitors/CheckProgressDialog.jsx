"use client";

import { Minus, Plus, X } from "lucide-react";
import {
  MAX_ADS_PER_COMPETITOR,
  MIN_ADS_PER_COMPETITOR,
  runEstimateLines,
  stepAdsPerCompetitor,
} from "@/lib/adsPerCompetitor";
import { useDialogBehaviour } from "./useDialogBehaviour";
import { CHECK_COOLDOWN_MINUTES, checkRunStatusMessage } from "@/lib/competitorCheck";

const panelStyle = {
  width: "min(520px, calc(100vw - 32px))",
  maxHeight: "calc(100vh - 64px)",
  overflowY: "auto",
  background: "rgba(11, 14, 20, 0.98)",
  border: "1px solid var(--border-subtle)",
  borderRadius: "14px",
  boxShadow: "0 24px 60px rgba(0,0,0,0.55)",
  padding: "20px",
};

const buttonBase = {
  padding: "8px 12px",
  borderRadius: "8px",
  fontSize: "13px",
  fontWeight: "700",
  cursor: "pointer",
};

function CompetitorSummary({ names, extra, total }) {
  return (
    <div style={{ marginTop: "16px" }}>
      <div style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase" }}>
        Competitors ({total})
      </div>
      <div style={{ marginTop: "6px", display: "flex", flexWrap: "wrap", gap: "6px" }}>
        {names.map((name, index) => (
          <span
            key={`${name}-${index}`}
            style={{
              fontSize: "11px", padding: "3px 8px", borderRadius: "999px",
              background: "rgba(56,189,248,0.12)", color: "#7dd3fc",
              border: "1px solid rgba(56,189,248,0.35)",
            }}
          >
            {name}
          </span>
        ))}
        {extra > 0 && <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>+{extra} more</span>}
        {total === 0 && <span style={{ fontSize: "12px", color: "#fca5a5" }}>No competitor selected</span>}
      </div>
    </div>
  );
}

function AdsPerCompetitorControl({ adsPerCompetitor, estimate, onChange }) {
  const stepButton = (disabled) => ({
    ...buttonBase, width: "34px", height: "34px", display: "grid", placeItems: "center",
    background: "rgba(255,255,255,0.05)", border: "1px solid var(--border-subtle)", color: "#fff",
    opacity: disabled ? 0.4 : 1,
  });
  return (
    <div style={{ marginTop: "18px" }}>
      <div style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase" }}>
        Ads per competitor
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: "10px", marginTop: "8px" }}>
        <button
          type="button"
          onClick={() => onChange(stepAdsPerCompetitor(adsPerCompetitor, -1))}
          disabled={adsPerCompetitor <= MIN_ADS_PER_COMPETITOR}
          aria-label="Fewer ads per competitor"
          style={stepButton(adsPerCompetitor <= MIN_ADS_PER_COMPETITOR)}
        >
          <Minus size={14} />
        </button>
        <div
          aria-live="polite"
          style={{
            minWidth: "46px", textAlign: "center", fontSize: "18px", fontWeight: "800", color: "#fff",
            padding: "4px 10px", borderRadius: "8px", background: "rgba(255,255,255,0.05)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          {adsPerCompetitor}
        </div>
        <button
          type="button"
          onClick={() => onChange(stepAdsPerCompetitor(adsPerCompetitor, 1))}
          disabled={adsPerCompetitor >= MAX_ADS_PER_COMPETITOR}
          aria-label="More ads per competitor"
          style={stepButton(adsPerCompetitor >= MAX_ADS_PER_COMPETITOR)}
        >
          <Plus size={14} />
        </button>
        <input
          type="range"
          min={MIN_ADS_PER_COMPETITOR}
          max={MAX_ADS_PER_COMPETITOR}
          step={1}
          value={adsPerCompetitor}
          onChange={(event) => onChange(stepAdsPerCompetitor(event.target.value, 0))}
          aria-label="Ads per competitor"
          style={{ flex: 1, accentColor: "#38bdf8" }}
        />
      </div>
      <div style={{ marginTop: "8px", fontSize: "11px", color: "var(--text-secondary)" }}>
        {estimate.itemsLabel} · {estimate.costLabel}
      </div>
    </div>
  );
}

function DialogActions({ busy, disabled, onStart, onCancel, runAnyway, onRunAnyway }) {
  return (
    <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "18px" }}>
      <button
        type="button"
        onClick={onCancel}
        style={{ ...buttonBase, background: "transparent", border: "1px solid var(--border-subtle)", color: "var(--text-secondary)" }}
      >
        Cancel
      </button>
      <button
        type="button"
        onClick={runAnyway ? onRunAnyway : onStart}
        disabled={busy || disabled}
        data-testid={runAnyway ? "check-run-anyway" : "check-start"}
        style={{
          ...buttonBase,
          background: busy || disabled ? "rgba(255,255,255,0.06)" : "linear-gradient(135deg, #0284c7, #0369a1)",
          border: "none", color: "#fff",
          cursor: busy || disabled ? "not-allowed" : "pointer",
        }}
      >
        {busy ? "Starting…" : runAnyway ? "Run anyway" : "Start check"}
      </button>
    </div>
  );
}

/**
 * The confirmation popup for "Check progress" (P4.1 A2 follow-up).
 *
 * It names the selected competitors, lets the user choose how many of each
 * competitor's newest ads the run keeps (1-30, remembered in the browser), shows the
 * Apify items and the estimated cost BEFORE anything is spent, and repeats the
 * cooldown rule. Nothing runs until Start is pressed.
 */
export default function CheckProgressDialog({
  open,
  competitorNames = [],
  adsPerCompetitor,
  cooldownMinutes = CHECK_COOLDOWN_MINUTES,
  busy = false,
  run = null,
  message = null,
  cooldown = false,
  wakeFailed = false,
  error = null,
  onAdsPerCompetitorChange,
  onStart,
  onRunAnyway,
  onCancel,
}) {
  const { panelRef, onOverlayClick } = useDialogBehaviour(open, onCancel);
  if (!open) return null;

  const estimate = runEstimateLines(competitorNames.length, adsPerCompetitor);
  const shownNames = competitorNames.slice(0, 8);
  const extra = competitorNames.length - shownNames.length;

  return (
    <div
      onClick={onOverlayClick}
      style={{
        position: "fixed", inset: 0, zIndex: 60,
        background: "rgba(0,0,0,0.62)", backdropFilter: "blur(2px)",
        display: "flex", alignItems: "center", justifyContent: "center", padding: "16px",
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="check-progress-title"
        tabIndex={-1}
        style={panelStyle}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px" }}>
          <div>
            <h2 id="check-progress-title" style={{ fontSize: "17px", fontWeight: "800", color: "#fff" }}>
              Run a progress check?
            </h2>
            <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "4px" }}>
              One capture per selected competitor, then one report.
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close"
            style={{ ...buttonBase, background: "transparent", border: "1px solid var(--border-subtle)", color: "var(--text-secondary)" }}
          >
            <X size={14} />
          </button>
        </div>

        <CompetitorSummary names={shownNames} extra={extra} total={competitorNames.length} />
        <AdsPerCompetitorControl
          adsPerCompetitor={adsPerCompetitor}
          estimate={estimate}
          onChange={onAdsPerCompetitorChange}
        />

        {(busy || run) && (
          <div
            data-testid="check-run-status"
            style={{
              marginTop: "14px", padding: "10px 12px", borderRadius: "8px", fontSize: "12px",
              background: "rgba(56,189,248,0.08)", border: "1px solid rgba(56,189,248,0.28)",
              color: "#bae6fd",
            }}
          >
            <strong>{checkRunStatusMessage(run) || (busy ? "Starting the worker…" : "")}</strong>
            {message && message !== checkRunStatusMessage(run) && (
              <div style={{ marginTop: "4px", color: "var(--text-secondary)" }}>{message}</div>
            )}
          </div>
        )}

        <div style={{
          marginTop: "16px", padding: "10px 12px", borderRadius: "8px", fontSize: "11px",
          background: "rgba(245,158,11,0.10)", border: "1px solid rgba(245,158,11,0.35)", color: "#fbbf24",
        }}>
          Cooldown: a competitor checked in the last {cooldownMinutes} minutes is refused, so this
          run may be skipped for some brands.
        </div>

        {error && (
          <div style={{ marginTop: "12px", fontSize: "12px", color: "#fca5a5" }}>{error}</div>
        )}

        <DialogActions
          busy={busy}
          disabled={competitorNames.length === 0}
          runAnyway={cooldown || wakeFailed}
          onRunAnyway={onRunAnyway}
          onStart={onStart}
          onCancel={onCancel}
        />
      </div>
    </div>
  );
}


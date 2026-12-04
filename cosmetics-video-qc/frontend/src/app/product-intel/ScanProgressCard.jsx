"use client";

import { ChevronDown } from "lucide-react";

import { formatElapsed, progressViewModel } from "@/lib/productIntel/scanUi.js";

const CHIP_STYLES = {
  green: { color: "#6ee7b7", background: "rgba(16,185,129,0.10)", border: "1px solid rgba(16,185,129,0.30)" },
  amber: { color: "#fcd34d", background: "rgba(245,158,11,0.10)", border: "1px solid rgba(245,158,11,0.30)" },
  red: { color: "#fca5a5", background: "rgba(239,68,68,0.10)", border: "1px solid rgba(239,68,68,0.32)" },
  rate: { color: "#fcd34d", background: "rgba(245,158,11,0.10)", border: "1px solid rgba(245,158,11,0.35)" },
  neutral: { color: "#cbd5e1", background: "rgba(148,163,184,0.10)", border: "1px solid rgba(148,163,184,0.28)" },
};

const PHASE_STEP_LABELS = {
  waking: "Waking worker",
  reading_catalogue: "Reading catalogue",
  waiting_rate_limit: "Rate-limit pause",
  matching: "Matching products",
  saving: "Saving results",
  stopping: "Stopping",
  done: "Done",
};

function groupCounts(stores = []) {
  let done = 0;
  let running = 0;
  let queued = 0;
  let issues = 0;
  for (const row of stores) {
    const status = String(row?.status || "");
    if (status === "complete") done += 1;
    else if (status === "running") running += 1;
    else if (status === "queued") queued += 1;
    else if (["failed", "blocked", "partial", "stopped"].includes(status)) issues += 1;
  }
  return { done, running, queued, issues };
}

export default function ScanProgressCard({ payload, now = Date.now() }) {
  const model = progressViewModel(payload, now);
  if (!model.total) return null;

  const overallPercent = Math.min(100, Math.max(0, Math.round((model.finished * 100) / model.total)));
  const counts = groupCounts(payload?.stores || []);
  const stepLabel = PHASE_STEP_LABELS[model.phase] || "Working";

  return (
    <div
      className="pi-card pi-progress-card"
      style={{ padding: 14, marginBottom: 14 }}
      data-testid="scan-progress"
      data-phase={model.phase}
      data-determinate={model.determinate ? "true" : "false"}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span className="pi-label" style={{ textTransform: "uppercase", letterSpacing: "0.05em" }}>
            Overall progress
          </span>
          <span style={{ fontSize: 12, fontWeight: 700, color: "#fff", fontVariantNumeric: "tabular-nums" }}>
            {model.finished} of {model.total} stores
          </span>
        </div>
        {model.elapsedSec != null ? (
          <span
            className="pi-small"
            style={{ display: "inline-flex", alignItems: "baseline", gap: 5, fontVariantNumeric: "tabular-nums" }}
          >
            <span style={{ color: "var(--text-muted)" }}>Elapsed</span>
            <span data-testid="scan-elapsed" style={{ color: "var(--text-secondary)", fontWeight: 600 }}>
              {formatElapsed(model.elapsedSec)}
            </span>
          </span>
        ) : null}
      </div>

      <div className="pi-progress-overall-track" style={{ marginTop: 8 }} aria-label="Overall scan progress">
        <div className="pi-progress-overall-fill" style={{ width: `${overallPercent}%` }} />
      </div>

      <div className="pi-progress-current" style={{ marginTop: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0, flexWrap: "wrap" }}>
            <span style={{ fontSize: 14, fontWeight: 700, color: "#fff", minWidth: 0 }}>
              {model.stopping ? "Stopping…" : model.store || "Preparing the scan"}
            </span>
            <span
              className={`pi-tag ${model.isWaiting || model.stopping ? "pi-tag-warn" : ""}`}
              data-testid="scan-phase-pill"
              style={{ fontSize: 10, padding: "2px 8px" }}
            >
              {stepLabel}
            </span>
          </div>
          {model.determinate ? (
            <span
              className="pi-num"
              data-testid="scan-percent"
              style={{ fontVariantNumeric: "tabular-nums", fontSize: 12, color: "var(--text-secondary)", fontWeight: 600 }}
            >
              {model.percent}%
            </span>
          ) : null}
        </div>

        <div className="pi-progress-track" style={{ marginTop: 9 }}>
          {model.determinate ? (
            <div
              className="pi-progress-fill"
              data-testid="scan-progress-bar"
              style={{ width: `${model.percent}%` }}
            />
          ) : (
            <div
              className="pi-progress-indeterminate"
              data-testid="scan-progress-bar"
              aria-label="Progress unknown"
            />
          )}
        </div>

        <div
          className="pi-small"
          data-testid="scan-status-line"
          style={{ marginTop: 8, fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.5 }}
        >
          {model.text}
        </div>
        {model.isWaiting ? (
          <div className="pi-small" style={{ marginTop: 4, fontSize: 11, color: "var(--text-muted)" }}>
            The store asked us to pause briefly. Products read so far are kept and scanning resumes automatically.
          </div>
        ) : null}
      </div>

      <div
        style={{
          marginTop: 12,
          paddingTop: 10,
          borderTop: "1px solid rgba(148,163,184,0.10)",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: 10,
          flexWrap: "wrap",
        }}
      >
        <div className="pi-small" style={{ display: "flex", gap: 10, flexWrap: "wrap", fontVariantNumeric: "tabular-nums" }}>
          <span>{model.summary}</span>
          {counts.done > 0 ? <span style={{ color: "#86efac" }}>{counts.done} done</span> : null}
          {counts.running > 0 ? <span style={{ color: "#fcd34d" }}>{counts.running} running</span> : null}
          {counts.queued > 0 ? <span>{counts.queued} queued</span> : null}
          {counts.issues > 0 ? <span style={{ color: "#fcd34d" }}>{counts.issues} partial/stopped</span> : null}
        </div>
      </div>

      <details className="pi-disclosure" style={{ marginTop: 8 }}>
        <summary className="pi-disclosure-summary" data-testid="scan-all-stores-toggle">
          <span>All stores ({model.total})</span>
          <ChevronDown size={13} className="pi-disclosure-chevron" />
        </summary>
        <div className="pi-chip-row" style={{ marginTop: 8 }} data-testid="scan-store-chips">
          {model.chips.map((chip) => (
            <span
              key={chip.store_id || chip.domain}
              className="pi-store-chip"
              data-testid={`scan-chip-${chip.domain}`}
              data-tone={chip.tone}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
                height: 22,
                padding: "0 8px",
                borderRadius: 999,
                fontSize: 10,
                fontWeight: 600,
                ...(CHIP_STYLES[chip.tone] || CHIP_STYLES.neutral),
              }}
            >
              <span>{chip.domain}</span>
              <span style={{ opacity: 0.85 }}>{chip.label}</span>
              {chip.tone === "rate" && chip.countdown ? (
                <span style={{ fontVariantNumeric: "tabular-nums" }}>{chip.countdown}</span>
              ) : null}
            </span>
          ))}
        </div>
      </details>
    </div>
  );
}

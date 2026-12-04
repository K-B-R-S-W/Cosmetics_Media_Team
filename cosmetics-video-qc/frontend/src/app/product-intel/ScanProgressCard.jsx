"use client";

import { formatElapsed, progressViewModel } from "@/lib/productIntel/scanUi.js";

/**
 * The running scan: one store, one phase line, one bar, one status line.
 *
 * Determinate only when the worker knows the expected page count (from the
 * store's last Complete scan). Otherwise the bar is an indeterminate shimmer,
 * which is honest about not knowing. The per-store chips are the compact list
 * under it; the Stop control stays in the popup footer.
 */
const CHIP_STYLES = {
  green: { color: "#6ee7b7", background: "rgba(16,185,129,0.10)", border: "1px solid rgba(16,185,129,0.30)" },
  amber: { color: "#fcd34d", background: "rgba(245,158,11,0.10)", border: "1px solid rgba(245,158,11,0.30)" },
  red: { color: "#fca5a5", background: "rgba(239,68,68,0.10)", border: "1px solid rgba(239,68,68,0.32)" },
  rate: { color: "#fcd34d", background: "rgba(245,158,11,0.10)", border: "1px solid rgba(245,158,11,0.35)" },
  neutral: { color: "#cbd5e1", background: "rgba(148,163,184,0.10)", border: "1px solid rgba(148,163,184,0.28)" },
};

export default function ScanProgressCard({ payload, now = Date.now() }) {
  const model = progressViewModel(payload, now);
  if (!model.total) return null;
  return (
    <div
      className="pi-card"
      style={{ padding: 12, marginBottom: 12 }}
      data-testid="scan-progress"
      data-phase={model.phase}
      data-determinate={model.determinate ? "true" : "false"}
    >
      <div style={{ display: "flex", justifyContent: "space-between", gap: 10, alignItems: "baseline" }}>
        <span style={{ fontSize: 13, fontWeight: 700, color: "#fff", minWidth: 0 }}>
          {model.stopping ? "Stopping…" : model.store || "Preparing the scan"}
        </span>
        <span style={{ display: "flex", gap: 10, alignItems: "baseline" }}>
          {model.elapsedSec != null ? (
            <span
              className="pi-small"
              data-testid="scan-elapsed"
              style={{ fontVariantNumeric: "tabular-nums" }}
            >
              {formatElapsed(model.elapsedSec)}
            </span>
          ) : null}
          {model.determinate ? (
            <span
              className="pi-num"
              data-testid="scan-percent"
              style={{ fontVariantNumeric: "tabular-nums", fontSize: 12 }}
            >
              {model.percent}%
            </span>
          ) : null}
        </span>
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
        style={{ marginTop: 8, fontSize: 12, color: "var(--text-secondary)" }}
      >
        {model.text}
      </div>

      <div className="pi-chip-row" style={{ marginTop: 9 }} data-testid="scan-store-chips">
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

      <div className="pi-small" style={{ marginTop: 6, fontSize: 11 }}>
        {model.summary}
      </div>
    </div>
  );
}

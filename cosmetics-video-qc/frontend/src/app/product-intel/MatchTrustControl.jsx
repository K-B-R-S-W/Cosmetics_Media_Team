"use client";

import { TRUST_MODES } from "@/lib/productIntel/constants.js";

export default function MatchTrustControl({ value = "strict", onChange }) {
  return (
    <div
      role="group"
      aria-label="Match trust mode"
      style={{
        display: "inline-flex",
        padding: 3,
        gap: 3,
        borderRadius: 10,
        background: "rgba(148,163,184,0.10)",
        border: "1px solid var(--border-subtle)",
      }}
    >
      {Object.entries(TRUST_MODES).map(([mode, label]) => {
        const active = value === mode;
        return (
          <button
            key={mode}
            type="button"
            onClick={() => onChange?.(mode)}
            aria-pressed={active}
            style={{
              padding: "6px 10px",
              borderRadius: 7,
              border: active ? "1px solid rgba(56,189,248,0.45)" : "1px solid transparent",
              background: active ? "rgba(56,189,248,0.16)" : "transparent",
              color: active ? "#7dd3fc" : "var(--text-secondary)",
              fontSize: 11,
              fontWeight: 800,
              cursor: "pointer",
            }}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

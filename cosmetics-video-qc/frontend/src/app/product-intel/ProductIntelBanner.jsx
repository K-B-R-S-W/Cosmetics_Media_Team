"use client";

import { AlertTriangle, CheckCircle2, Clock, Info, X } from "lucide-react";

/**
 * One banner for every scan outcome.
 *
 * Variants: success (green), partial (amber), rate-limited (amber, clock),
 * failed/blocked (red) and the neutral info state for the live banner. Each has
 * an icon, a bold title and ONE detail line; errors use role="alert" and are
 * never auto-dismissed by the caller. Every control is a native button or link,
 * so keyboard operation needs no extra handler.
 */
const TONES = {
  success: {
    title: "#6ee7b7",
    background: "rgba(16,185,129,0.10)",
    border: "1px solid rgba(16,185,129,0.35)",
    icon: CheckCircle2,
  },
  partial: {
    title: "#fcd34d",
    background: "rgba(245,158,11,0.10)",
    border: "1px solid rgba(245,158,11,0.35)",
    icon: AlertTriangle,
  },
  rate: {
    title: "#fcd34d",
    background: "rgba(245,158,11,0.10)",
    border: "1px solid rgba(245,158,11,0.35)",
    icon: Clock,
  },
  failed: {
    title: "#fca5a5",
    background: "rgba(239,68,68,0.10)",
    border: "1px solid rgba(239,68,68,0.38)",
    icon: AlertTriangle,
  },
  info: {
    title: "#c4b5fd",
    background: "rgba(var(--accent-2-rgb),0.10)",
    border: "1px solid rgba(var(--accent-2-rgb),0.35)",
    icon: Info,
  },
};

export default function ProductIntelBanner({
  tone = "info",
  title,
  detail = null,
  actions = [],
  onDismiss = null,
  dismissLabel = "Dismiss",
  testId = "pi-banner",
  state = null,
  children = null,
}) {
  const palette = TONES[tone] || TONES.info;
  const Icon = palette.icon;
  const isError = tone === "failed";
  return (
    <div
      role={isError ? "alert" : "status"}
      aria-live={isError ? "assertive" : "polite"}
      data-testid={testId}
      data-tone={tone}
      data-state={state || undefined}
      className="pi-banner"
      style={{
        background: palette.background,
        border: palette.border,
        color: palette.title,
        display: "flex",
        alignItems: "flex-start",
        gap: 10,
        padding: "10px 10px 10px 12px",
        borderRadius: 10,
        marginTop: 12,
        fontSize: 12,
      }}
    >
      <Icon size={16} color={palette.title} style={{ flex: "0 0 auto", marginTop: 1 }} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: palette.title }}>{title}</div>
        {detail ? (
          <div style={{ marginTop: 2, fontSize: 12, color: "var(--text-secondary)" }}>
            {detail}
          </div>
        ) : null}
        {children}
      </div>
      <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
        {actions.map((action) => (
          <button
            key={action.label}
            type="button"
            className={
              action.primary
                ? "pi-btn-primary"
                : action.secondary
                  ? "pi-btn-ghost"
                  : "pi-btn-secondary"
            }
            disabled={Boolean(action.disabled)}
            onClick={action.onClick}
            title={action.title || action.label}
          >
            {action.label}
          </button>
        ))}
        {onDismiss ? (
          <button
            type="button"
            onClick={onDismiss}
            aria-label={dismissLabel}
            title={dismissLabel}
            style={{
              display: "grid",
              placeItems: "center",
              width: 22,
              height: 22,
              padding: 0,
              borderRadius: 6,
              border: "1px solid transparent",
              background: "transparent",
              color: "inherit",
              opacity: 0.85,
              cursor: "pointer",
            }}
          >
            <X size={13} />
          </button>
        ) : null}
      </div>
    </div>
  );
}

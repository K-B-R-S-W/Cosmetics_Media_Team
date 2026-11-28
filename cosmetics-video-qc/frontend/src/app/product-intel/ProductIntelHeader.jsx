"use client";

import { AlertTriangle, Info, RefreshCw } from "lucide-react";

import { formatDateTime } from "@/lib/productIntel/format.js";

/**
 * CHECKPOINT 11C 1.1/1.2: Product Intel's header now uses the Competitor Intel
 * page as its reference, copied into this file — the reference page is never
 * edited, and nothing shared (globals.css, NavLinks) is touched.
 *
 * The values are taken from `app/competitors/page.jsx`:
 *   title      28px / 800 / -0.5px letter-spacing
 *   subtitle   14px, var(--text-secondary), 4px above
 *   primary    linear-gradient(135deg,#a855f7,#9333ea), 10px 18px, radius 10,
 *              12px / 700, box-shadow 0 4px 14px rgba(168,85,247,0.35)
 *   secondary  transparent, 1px var(--border-subtle), 10px 16px, radius 10,
 *              12px / 600
 *   teal       rgba(56,189,248,0.14) fill, rgba(56,189,248,0.45) border,
 *              10px 16px, radius 10, 12px / 700, #bae6fd
 */
export const PRIMARY_BUTTON_STYLE = {
  background: "linear-gradient(135deg,#a855f7,#9333ea)",
  // The reference button is measured at exactly 34px with `border: 0 none`, so a
  // borderless box is what matches it; adding a 1px border made the button 3px
  // taller than the reference.
  border: "none",
  color: "#fff",
  padding: "10px 18px",
  borderRadius: 10,
  fontSize: 12,
  fontWeight: 700,
  display: "inline-flex",
  alignItems: "center",
  gap: 8,
  whiteSpace: "nowrap",
  cursor: "pointer",
  boxShadow: "0 4px 14px rgba(168,85,247,0.35)",
  // The reference is 34px tall because its label line box is 14px (Arial). Plus
  // Jakarta Sans at 12px gives a 15px line box, which would make the button 35px.
  // Pinning the label to the reference's 14px keeps the geometry identical while
  // still using the app font the owner requires.
  lineHeight: "14px",
};

export const SECONDARY_BUTTON_STYLE = {
  background: "transparent",
  border: "1px solid var(--border-subtle)",
  color: "#fff",
  padding: "10px 16px",
  borderRadius: 10,
  fontSize: 12,
  fontWeight: 600,
  display: "inline-flex",
  alignItems: "center",
  gap: 8,
  whiteSpace: "nowrap",
  cursor: "pointer",
};

export const TEAL_BUTTON_STYLE = {
  background: "rgba(56,189,248,0.14)",
  border: "1px solid rgba(56,189,248,0.45)",
  color: "#bae6fd",
  padding: "10px 16px",
  borderRadius: 10,
  fontSize: 12,
  fontWeight: 700,
  display: "inline-flex",
  alignItems: "center",
  gap: 8,
  whiteSpace: "nowrap",
  cursor: "pointer",
};

export const CARD_STYLE = {
  background: "rgba(255,255,255,0.03)",
  border: "1px solid var(--border-subtle)",
  borderRadius: 12,
  padding: "14px 16px",
};

const STATE_COLOURS = {
  idle: "#6ee7b7",
  scanning: "#38bdf8",
  attention: "#fcd34d",
};

export default function ProductIntelHeader({
  state = "idle",
  lastCompetitorScan = null,
  ownScan = null,
  verifiedMatches = null,
  competitorCount = null,
  onScan,
  onHowMatching,
  onRefresh = null,
  refreshLabel = "Refresh",
  refreshIndicator = null,
  subtitle = "Competitor prices, brand presence and price changes, verified product by product.",
}) {
  const stateLabel =
    state === "scanning" ? "Scanning" : state === "attention" ? "Needs attention" : "Idle";
  const dot = STATE_COLOURS[state] || STATE_COLOURS.idle;
  return (
    <div style={{ marginBottom: 24 }}>
      <div
        style={{
          marginBottom: 16,
          display: "flex",
          flexWrap: "wrap",
          gap: 12,
          justifyContent: "space-between",
          alignItems: "flex-end",
        }}
      >
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <h1 style={{ fontSize: 28, fontWeight: 800, letterSpacing: "-0.5px" }}>Product Intel</h1>
            <button
              type="button"
              onClick={onHowMatching}
              aria-label="How matching works"
              title="How matching works"
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                width: 24,
                height: 24,
                borderRadius: 999,
                border: "1px solid var(--border-subtle)",
                background: "transparent",
                color: "var(--text-secondary)",
                cursor: "pointer",
              }}
            >
              <Info size={13} />
            </button>
          </div>
          <p style={{ color: "var(--text-secondary)", fontSize: 14, marginTop: 4 }}>{subtitle}</p>
        </div>
      </div>

      <div
        style={{ ...CARD_STYLE, display: "flex", flexWrap: "wrap", gap: 16, alignItems: "center", justifyContent: "space-between" }}
        data-testid="product-intel-status-card"
      >
        <div style={{ display: "grid", gap: 6, minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
            <span
              aria-hidden="true"
              style={{ width: 7, height: 7, borderRadius: 999, background: dot, display: "inline-block" }}
            />
            <span style={{ fontSize: 12, fontWeight: 700, color: "#fff" }}>{stateLabel}</span>
            {state === "attention" ? <AlertTriangle size={12} color={STATE_COLOURS.attention} /> : null}
          </div>
          <div style={{ fontSize: 12, color: "var(--text-secondary)" }} data-testid="last-competitor-scan">
            <strong style={{ color: "#fff", fontWeight: 600 }}>Last competitor scan</strong>{" "}
            {lastCompetitorScan
              ? formatDateTime(lastCompetitorScan.finished_at || lastCompetitorScan.created_at)
              : "never"}
            {ownScan ? (
              <span style={{ color: "var(--text-muted)" }}>
                {" "}
                · our catalogue {formatDateTime(ownScan.finished_at || ownScan.created_at)}
              </span>
            ) : null}
          </div>
          <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
            {verifiedMatches !== null ? `${verifiedMatches.toLocaleString()} verified matches` : "no verified matches yet"}
            {competitorCount !== null ? ` · ${competitorCount} competitors` : ""}
          </div>
        </div>

        <div style={{ display: "flex", gap: 9, alignItems: "center", flexWrap: "wrap" }}>
          {onRefresh ? (
            <button type="button" onClick={onRefresh} style={TEAL_BUTTON_STYLE} data-testid="product-refresh">
              <RefreshCw size={14} />
              <span>{refreshLabel}</span>
            </button>
          ) : null}
          {refreshIndicator}
          <button
            type="button"
            onClick={onScan}
            data-testid="product-scan-open"
            style={PRIMARY_BUTTON_STYLE}
          >
            <RefreshCw size={14} />
            <span>Scan stores</span>
          </button>
        </div>
      </div>
    </div>
  );
}

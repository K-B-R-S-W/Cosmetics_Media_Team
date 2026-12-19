"use client";

import { AlertTriangle, Download, Info, Loader2, RefreshCw } from "lucide-react";

import { formatDateTime } from "@/lib/productIntel/format.js";
import RefreshIndicator from "./RefreshIndicator";

/**
 * CHECKPOINT 11C 1.1/1.2: Product Intel's header now uses the Competitor Intel
 * page as its reference, copied into this file — the reference page is never
 * edited, and nothing shared (globals.css, NavLinks) is touched.
 *
 * CHECKPOINT 13 D15.7: the status card is the Competitor Intel shell with a
 * measured layout instead of a crammed two-line block:
 *
 *   * 24px padding on the card, one row on desktop;
 *   * left: the state pill (dot + Idle / Scanning / Needs attention);
 *   * middle: four stat blocks with 1px dividers — last competitor scan, our
 *     catalogue, verified matches, competitors;
 *   * right: "updated 3m ago" with the icon refresh, then the primary Scan
 *     button, bottom-aligned on desktop and stacked on mobile;
 *   * the spacing scale is 8 / 12 / 16 / 24, and nothing wraps mid-phrase.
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
  background: "linear-gradient(135deg,var(--accent-purple),var(--accent-purple-deep))",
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
  boxShadow: "0 4px 14px rgba(var(--accent-2-rgb),0.35)",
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
  stopping: "#fcd34d",
  attention: "#fcd34d",
};

/**
 * A count the header may not know yet.
 *
 * D15.4: "unknown is never zero". A number renders with thousands separators; a
 * null/undefined renders an em dash, so a failed load can never masquerade as a
 * real 0 and "no verified matches yet" is never printed as a fact.
 */
export function countText(value) {
  if (value === null || value === undefined || value === "") return "—";
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return number.toLocaleString();
}

/** One stat block: a small label above a readable value. */
function Stat({ label, value, hint, testId }) {
  return (
    <div
      style={{
        minWidth: 0,
        paddingLeft: 16,
        borderLeft: "1px solid var(--border-subtle)",
        display: "grid",
        gap: 3,
      }}
      data-testid={testId}
    >
      <span
        style={{
          fontSize: 10,
          fontWeight: 600,
          letterSpacing: "0.04em",
          textTransform: "uppercase",
          color: "var(--text-muted)",
          whiteSpace: "nowrap",
        }}
      >
        {label}
      </span>
      <span style={{ fontSize: 13, fontWeight: 700, color: "#fff", whiteSpace: "nowrap" }}>
        {value}
      </span>
      {hint ? (
        <span style={{ fontSize: 11, color: "var(--text-muted)", whiteSpace: "nowrap" }}>
          {hint}
        </span>
      ) : null}
    </div>
  );
}

export default function ProductIntelHeader({
  state = "idle",
  lastCompetitorScan = null,
  ownScan = null,
  verifiedMatches = null,
  competitorCount = null,
  onScan,
  onHowMatching,
  onRefresh = null,
  onExport = null,
  exporting = false,
  refreshIndicator = null,
  updatedAt = null,
  refreshing = false,
  subtitle = "Competitor prices, brand presence and price changes, verified product by product.",
}) {
  const stateLabel =
    state === "stopping"
      ? "Stopping…"
      : state === "scanning"
        ? "Scanning"
        : state === "attention"
          ? "Needs attention"
          : "Idle";
  const dot = STATE_COLOURS[state] || STATE_COLOURS.idle;

  const lastCompetitorValue = lastCompetitorScan
    ? formatDateTime(lastCompetitorScan.finished_at || lastCompetitorScan.created_at)
    : "never";
  const ownValue = ownScan
    ? formatDateTime(ownScan.finished_at || ownScan.created_at)
    : "never";
  const ownHint = ownScan?.records_read != null ? `${Number(ownScan.records_read).toLocaleString()} products` : null;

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
            <h1 style={{ fontSize: 28, fontWeight: 800, letterSpacing: "-0.5px", margin: 0 }}>Product Intel</h1>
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
        {onExport ? (
          // The export covers the whole page (brand presence, prices, price changes),
          // so it lives with the page title and stays visible on every tab. It is a
          // secondary button: "Scan stores" stays the one primary action.
          <button
            type="button"
            onClick={onExport}
            disabled={exporting}
            aria-busy={exporting}
            data-testid="product-export"
            title="Download an Excel workbook: brand presence, product vs competitor prices, and the last 30 days of price changes"
            style={{
              ...SECONDARY_BUTTON_STYLE,
              // Competitor Intel's "Schedule" button is the reference for a secondary
              // action: a faint fill, 10px 14px, weight 700. Copied here, never edited there.
              background: "rgba(255,255,255,0.04)",
              padding: "10px 14px",
              fontWeight: 700,
              // Same width idle and busy, so the button does not jump when it spins.
              minWidth: 148,
              justifyContent: "center",
              cursor: exporting ? "progress" : "pointer",
              opacity: exporting ? 0.75 : 1,
            }}
          >
            {exporting ? (
              <Loader2 size={14} style={{ animation: "pi-spin 0.8s linear infinite" }} />
            ) : (
              <Download size={14} />
            )}
            <span>{exporting ? "Preparing Excel…" : "Export Excel"}</span>
          </button>
        ) : null}
      </div>

      <div
        className="pi-status-card"
        style={{
          ...CARD_STYLE,
          padding: 24,
          display: "flex",
          flexWrap: "wrap",
          gap: 24,
          alignItems: "center",
          justifyContent: "space-between",
        }}
        data-testid="product-intel-status-card"
      >
        <div className="pi-status-main" style={{ display: "flex", flexWrap: "wrap", gap: 24, alignItems: "center", minWidth: 0 }}>
          <div style={{ display: "grid", gap: 4, minWidth: 104 }}>
            <span
              style={{
                fontSize: 10,
                fontWeight: 600,
                letterSpacing: "0.04em",
                textTransform: "uppercase",
                color: "var(--text-muted)",
              }}
            >
              Status
            </span>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
              <span
                aria-hidden="true"
                style={{
                  width: 8,
                  height: 8,
                  borderRadius: 999,
                  background: dot,
                  display: "inline-block",
                  flexShrink: 0,
                }}
              />
              <span style={{ fontSize: 13, fontWeight: 700, color: "#fff", whiteSpace: "nowrap" }}>
                {stateLabel}
              </span>
              {state === "attention" ? <AlertTriangle size={12} color={STATE_COLOURS.attention} /> : null}
            </span>
          </div>

          <div className="pi-status-stats" style={{ display: "flex", flexWrap: "wrap", gap: 16, minWidth: 0 }}>
            <Stat
              label="Last competitor scan"
              value={lastCompetitorValue}
              testId="last-competitor-scan"
            />
            <Stat label="Our catalogue" value={ownValue} hint={ownHint} testId="our-catalogue" />
            <Stat
              label="Verified matches"
              value={countText(verifiedMatches)}
              testId="verified-matches"
            />
            <Stat
              label="Competitors"
              value={countText(competitorCount)}
              testId="competitor-count"
            />
          </div>
        </div>

        <div
          className="pi-status-actions"
          style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}
        >
          {refreshIndicator || (
            <RefreshIndicator at={updatedAt} onRefresh={onRefresh} busy={refreshing} />
          )}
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

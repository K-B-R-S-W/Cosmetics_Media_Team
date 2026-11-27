"use client";

import { Info, PlayCircle } from "lucide-react";

import { formatDateTime } from "@/lib/productIntel/format.js";

// The primary button matches the Dashboard's "Analyze Video" treatment exactly:
// the same red-pink gradient, radius and weight, so Product Intel reads as part
// of the same application. No underline, no second primary action.
export const PRIMARY_BUTTON_STYLE = {
  background: "linear-gradient(135deg,#f43f5e,#e11d48)",
  color: "#fff",
  padding: "10px 18px",
  borderRadius: 10,
  border: 0,
  fontWeight: 700,
  fontSize: 13,
  display: "inline-flex",
  alignItems: "center",
  gap: 8,
  boxShadow: "0 4px 14px rgba(244,63,94,0.35)",
  cursor: "pointer",
};

export default function ProductIntelHeader({
  lastScan,
  onScan,
  onHowMatching,
  refreshIndicator = null,
  subtitle = "Competitor prices, brand presence and price changes, verified product by product.",
}) {
  return (
    <header
      style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "flex-start",
        gap: 16,
        flexWrap: "wrap",
        paddingBottom: 14,
        borderBottom: "1px solid var(--border-subtle)",
      }}
    >
      <div style={{ minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <h1 style={{ fontSize: 24, fontWeight: 700, color: "#fff", letterSpacing: -0.3 }}>
            Product Intel
          </h1>
          <button
            type="button"
            onClick={onHowMatching}
            aria-label="How matching works"
            title="How matching works"
            className="pi-icon-button"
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
        <p style={{ marginTop: 5, fontSize: 13, color: "var(--text-secondary)", lineHeight: 1.55, maxWidth: 680 }}>
          {subtitle}
        </p>
        <div
          style={{
            display: "flex",
            gap: 10,
            alignItems: "center",
            flexWrap: "wrap",
            marginTop: 9,
            fontSize: 12,
            color: "var(--text-secondary)",
          }}
          data-testid="product-intel-status-line"
        >
          <span>
            {lastScan
              ? `Last full scan ${formatDateTime(lastScan.finished_at || lastScan.created_at)}`
              : "No full scan yet"}
          </span>
          {refreshIndicator}
        </div>
      </div>

      <div style={{ display: "flex", gap: 9, alignItems: "center", flexWrap: "wrap" }}>
        <button
          type="button"
          onClick={onScan}
          data-testid="product-scan-open"
          style={PRIMARY_BUTTON_STYLE}
        >
          <PlayCircle size={16} /> Scan
        </button>
      </div>
    </header>
  );
}

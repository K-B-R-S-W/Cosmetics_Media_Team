"use client";

import { PlayCircle, ShieldQuestion } from "lucide-react";

import { formatDateTime } from "@/lib/productIntel/format.js";
import { STORE_STATUS } from "@/lib/productIntel/constants.js";
import MatchTrustControl from "./MatchTrustControl";

export default function ProductIntelHeader({
  lastScan,
  onScan,
  trustMode,
  onTrustChange,
  showTrust = true,
  onHowMatching,
  refreshIndicator = null,
}) {
  const status = lastScan?.status || "not_checked";
  return (
    <header
      style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "flex-start",
        gap: 14,
        flexWrap: "wrap",
        paddingBottom: 14,
        borderBottom: "1px solid var(--border-subtle)",
      }}
    >
      <div style={{ minWidth: 0 }}>
        <h1 style={{ fontSize: 24, fontWeight: 800, color: "#fff", letterSpacing: -0.4 }}>Product Intel</h1>
        <p style={{ marginTop: 5, fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.6, maxWidth: 720 }}>
          Match our products and variants to competitor webstores, then see brand presence,
          price position and price/stock changes. Scans start only when you press Scan.
        </p>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginTop: 9, fontSize: 11, color: "var(--text-secondary)" }}>
          <span style={{ padding: "3px 8px", borderRadius: 999, border: "1px solid var(--border-subtle)", background: "rgba(148,163,184,0.08)" }}>
            Last scan: {lastScan ? `${STORE_STATUS[status] || status} · ${formatDateTime(lastScan.finished_at || lastScan.created_at)}` : "No scan yet"}
          </span>
          <button type="button" onClick={onHowMatching} style={{ display: "inline-flex", alignItems: "center", gap: 5, border: 0, background: "transparent", color: "#7dd3fc", fontSize: 11, fontWeight: 800, cursor: "pointer", textDecoration: "underline" }}>
            <ShieldQuestion size={13} /> How matching works
          </button>
          {refreshIndicator}
        </div>
      </div>

      <div style={{ display: "flex", gap: 9, alignItems: "center", flexWrap: "wrap" }}>
        {showTrust && <MatchTrustControl value={trustMode} onChange={onTrustChange} />}
        <button
          type="button"
          onClick={onScan}
          data-testid="product-scan-open"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            padding: "9px 14px",
            borderRadius: 9,
            border: "none",
            background: "linear-gradient(135deg,#06b6d4,#a855f7)",
            color: "#fff",
            fontSize: 12,
            fontWeight: 800,
            cursor: "pointer",
          }}
        >
          <PlayCircle size={15} /> Scan
        </button>
      </div>
    </header>
  );
}

"use client";

import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { useDialogBehaviour } from "./useDialogBehaviour";
import { formatEstimateUsd } from "@/lib/profileRefresh";

const panelStyle = {
  width: "min(460px, calc(100vw - 32px))",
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

function platformLine(estimate) {
  const labels = { youtube: "YouTube", facebook: "Facebook", instagram: "Instagram", tiktok: "TikTok" };
  return Object.entries(estimate?.byPlatform || {})
    .filter(([, value]) => Number(value?.count) > 0)
    .map(([platform, value]) => `${labels[platform] || platform} ${value.count}`)
    .join(" · ");
}

export default function RefreshFollowersDialog({
  open,
  estimate = null,
  busy = false,
  error = null,
  onConfirm,
  onCancel,
}) {
  const { panelRef, onOverlayClick } = useDialogBehaviour(open, onCancel);
  if (!open || typeof document === "undefined") return null;

  const accounts = Number(estimate?.accounts) || 0;
  const breakdown = platformLine(estimate);

  return createPortal(
    <div
      onClick={onOverlayClick}
      style={{
        position: "fixed", inset: 0, zIndex: 210,
        background: "rgba(0,0,0,0.62)", backdropFilter: "blur(2px)",
        display: "flex", alignItems: "center", justifyContent: "center", padding: "16px",
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="refresh-followers-title"
        tabIndex={-1}
        style={panelStyle}
        data-testid="refresh-followers-dialog"
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px" }}>
          <div>
            <h2 id="refresh-followers-title" style={{ fontSize: "17px", fontWeight: "800", color: "#fff" }}>
              Refresh followers &amp; subscribers
            </h2>
            <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "4px" }}>
              Profiles-only capture for every active competitor account.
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

        <div
          data-testid="refresh-followers-estimate"
          style={{
            marginTop: "16px", padding: "12px 14px", borderRadius: "10px",
            background: "rgba(56,189,248,0.08)", border: "1px solid rgba(56,189,248,0.30)",
            color: "#bae6fd", fontSize: "12px", lineHeight: 1.6,
          }}
        >
          <strong>Estimated cost: about {formatEstimateUsd(estimate?.totalUsd)}</strong>
          {accounts > 0 ? ` for ${accounts} active accounts` : " for all active accounts"}.
          {breakdown ? <span style={{ display: "block", color: "var(--text-secondary)" }}>{breakdown}</span> : null}
        </div>

        <p style={{ fontSize: "12px", color: "var(--text-secondary)", lineHeight: 1.6, marginTop: "12px" }}>
          This uses Apify credit. The run stops if the credit is exhausted or the cost cap
          is reached; accounts already captured are kept. Scan Trends Now is unchanged.
        </p>

        {error && (
          <p style={{ fontSize: "12px", color: "#fca5a5", marginTop: "10px" }} role="alert">
            {error}
          </p>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "20px" }}>
          <button
            type="button"
            onClick={onCancel}
            data-testid="refresh-followers-cancel"
            style={{ ...buttonBase, background: "transparent", border: "1px solid var(--border-subtle)", color: "var(--text-secondary)" }}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            data-testid="refresh-followers-confirm"
            style={{
              ...buttonBase,
              background: busy ? "rgba(255,255,255,0.06)" : "linear-gradient(135deg, #0ea5e9, #0284c7)",
              border: "none", color: "#fff",
              cursor: busy ? "not-allowed" : "pointer",
            }}
          >
            {busy ? "Starting…" : "Refresh followers"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

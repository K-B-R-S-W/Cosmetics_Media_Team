"use client";

import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { useDialogBehaviour } from "./useDialogBehaviour";

const panelStyle = {
  width: "min(440px, calc(100vw - 32px))",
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

export default function StopScanDialog({
  open,
  busy = false,
  error = null,
  onConfirm,
  onCancel,
  title = "Stop scan?",
  body = "Stop the scan after the account currently being fetched? Posts already collected are kept. Requests already sent to Apify may still finish and be billed.",
  confirmLabel = "Stop scan",
  testIdPrefix = "stop-scan",
}) {
  const { panelRef, onOverlayClick } = useDialogBehaviour(open, onCancel);
  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      onClick={onOverlayClick}
      style={{
        position: "fixed", inset: 0, zIndex: 200,
        background: "rgba(0,0,0,0.62)", backdropFilter: "blur(2px)",
        display: "flex", alignItems: "center", justifyContent: "center", padding: "16px",
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${testIdPrefix}-title`}
        tabIndex={-1}
        style={panelStyle}
        data-testid={`${testIdPrefix}-dialog`}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px" }}>
          <h2 id={`${testIdPrefix}-title`} style={{ fontSize: "17px", fontWeight: "800", color: "#fff" }}>
            {title}
          </h2>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close"
            style={{ ...buttonBase, background: "transparent", border: "1px solid var(--border-subtle)", color: "var(--text-secondary)" }}
          >
            <X size={14} />
          </button>
        </div>

        <p style={{ fontSize: "12px", color: "var(--text-secondary)", lineHeight: 1.6, marginTop: "12px" }}>
          {body}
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
            data-testid={`${testIdPrefix}-cancel`}
            style={{ ...buttonBase, background: "transparent", border: "1px solid var(--border-subtle)", color: "var(--text-secondary)" }}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            data-testid={`${testIdPrefix}-confirm`}
            style={{
              ...buttonBase,
              background: busy ? "rgba(255,255,255,0.06)" : "linear-gradient(135deg, #f59e0b, #d97706)",
              border: "none", color: "#111827",
              cursor: busy ? "not-allowed" : "pointer",
            }}
          >
            {busy ? "Stopping…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

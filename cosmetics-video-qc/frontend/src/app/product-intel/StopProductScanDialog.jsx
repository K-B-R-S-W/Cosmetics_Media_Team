"use client";

import { createPortal } from "react-dom";
import { X } from "lucide-react";

import { useDialogBehaviour } from "@/app/competitors/useDialogBehaviour";

const button = {
  padding: "8px 12px",
  borderRadius: 8,
  fontSize: 12,
  fontWeight: 800,
  cursor: "pointer",
};

export default function StopProductScanDialog({ open, busy = false, error = null, onConfirm, onCancel }) {
  const { panelRef, onOverlayClick } = useDialogBehaviour(open, onCancel);
  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      onClick={onOverlayClick}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 240,
        background: "rgba(0,0,0,0.66)",
        backdropFilter: "blur(2px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 16,
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="stop-product-scan-title"
        tabIndex={-1}
        style={{
          width: "min(460px, 100%)",
          background: "rgba(11,14,20,0.98)",
          border: "1px solid var(--border-subtle)",
          borderRadius: 14,
          boxShadow: "0 24px 60px rgba(0,0,0,0.55)",
          padding: 20,
        }}
        data-testid="stop-product-scan-dialog"
      >
        <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
          <h2 id="stop-product-scan-title" style={{ fontSize: 17, fontWeight: 800, color: "#fff" }}>
            Stop Product Intel scan?
          </h2>
          <button type="button" onClick={onCancel} aria-label="Close" style={{ ...button, border: "1px solid var(--border-subtle)", background: "transparent", color: "var(--text-secondary)" }}>
            <X size={14} />
          </button>
        </div>
        <p style={{ marginTop: 12, fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.6 }}>
          The store currently being read finishes as Partial. Rows already read are saved before
          the store stops, so products already observed are kept. Queued stores are marked Partial
          and are not started.
        </p>
        {error && (
          <p role="alert" style={{ marginTop: 10, fontSize: 12, color: "#fca5a5" }}>
            {error}
          </p>
        )}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 20 }}>
          <button type="button" onClick={onCancel} style={{ ...button, border: "1px solid var(--border-subtle)", background: "transparent", color: "var(--text-secondary)" }}>
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            data-testid="stop-product-scan-confirm"
            style={{
              ...button,
              border: "none",
              background: busy ? "rgba(255,255,255,0.06)" : "linear-gradient(135deg,#f59e0b,#d97706)",
              color: "#111827",
              cursor: busy ? "not-allowed" : "pointer",
            }}
          >
            {busy ? "Stopping…" : "Stop scan"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

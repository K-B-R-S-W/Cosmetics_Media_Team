"use client";

import { createPortal } from "react-dom";
import { X } from "lucide-react";

import { useDialogBehaviour } from "@/app/competitors/useDialogBehaviour";

/**
 * CHECKPOINT 17 Step 4: the watsans.lk confirmation.
 *
 * Same structure, portal and tokens as StopProductScanDialog, so the two
 * popups in this flow look like one product. It is a confirmation, never a
 * setting: Cancel starts nothing, Continue sends exactly the request that was
 * about to be sent, and closing it leaves the worker alone.
 */
const button = {
  padding: "8px 12px",
  borderRadius: 8,
  fontSize: 12,
  fontWeight: 800,
  cursor: "pointer",
};

export default function WatsansSlowScanDialog({ open, copy = null, onCancel, onContinue }) {
  const { panelRef, onOverlayClick } = useDialogBehaviour(open, onCancel);
  if (!open || !copy || typeof document === "undefined") return null;

  return createPortal(
    <div
      onClick={onOverlayClick}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 245,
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
        aria-labelledby="watsans-slow-scan-title"
        aria-describedby="watsans-slow-scan-body"
        tabIndex={-1}
        style={{
          width: "min(480px, 100%)",
          background: "rgba(11,14,20,0.98)",
          border: "1px solid var(--border-subtle)",
          borderRadius: 14,
          boxShadow: "0 24px 60px rgba(0,0,0,0.55)",
          padding: 20,
        }}
        data-testid="watsans-slow-scan-dialog"
        data-mode={copy.mode}
      >
        <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
          <h2 id="watsans-slow-scan-title" style={{ fontSize: 17, fontWeight: 800, color: "#fff" }}>
            {copy.title}
          </h2>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close"
            style={{
              ...button,
              border: "1px solid var(--border-subtle)",
              background: "transparent",
              color: "var(--text-secondary)",
            }}
          >
            <X size={14} />
          </button>
        </div>

        <div id="watsans-slow-scan-body" style={{ marginTop: 12, display: "grid", gap: 10 }}>
          {copy.lines.map((line, index) => (
            <p
              key={index}
              style={
                index === 0
                  ? {
                      margin: 0,
                      padding: "10px 12px",
                      borderRadius: 10,
                      border: "1px solid rgba(245,158,11,0.35)",
                      background: "rgba(245,158,11,0.09)",
                      color: "#fcd34d",
                      fontSize: 12,
                      lineHeight: 1.6,
                      fontWeight: 600,
                    }
                  : {
                      margin: 0,
                      fontSize: 12,
                      lineHeight: 1.6,
                      color: "var(--text-secondary)",
                    }
              }
              data-testid={`watsans-slow-scan-line-${index}`}
            >
              {line}
            </p>
          ))}
        </div>

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 20 }}>
          <button
            type="button"
            onClick={onCancel}
            data-testid="watsans-slow-scan-cancel"
            style={{
              ...button,
              border: "1px solid var(--border-subtle)",
              background: "transparent",
              color: "var(--text-secondary)",
            }}
          >
            {copy.cancel_label}
          </button>
          <button
            type="button"
            onClick={onContinue}
            data-testid="watsans-slow-scan-continue"
            style={{
              ...button,
              border: "none",
              background: "linear-gradient(135deg,var(--accent-purple),var(--accent-purple-deep))",
              color: "#fff",
              boxShadow: "0 4px 14px rgba(var(--accent-2-rgb),0.35)",
            }}
          >
            {copy.confirm_label}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

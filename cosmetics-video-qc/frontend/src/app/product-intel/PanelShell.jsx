"use client";

import { createPortal } from "react-dom";
import { X } from "lucide-react";

import { useDialogBehaviour } from "@/app/competitors/useDialogBehaviour";

/** The dialog shared by Check price and Search stores. Mounted only while open. */
export default function PanelShell({ title, subtitle, onClose, testId, labelId, children }) {
  const { panelRef, onOverlayClick } = useDialogBehaviour(true, onClose);
  if (typeof document === "undefined") return null;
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
        aria-labelledby={labelId}
        tabIndex={-1}
        style={{
          width: "min(860px, 100%)",
          maxHeight: "90vh",
          overflowY: "auto",
          fontFamily: "var(--font-sans)",
          fontSize: 12,
          color: "var(--text-secondary)",
          background: "rgba(11,14,20,0.98)",
          border: "1px solid var(--border-subtle)",
          borderRadius: 14,
          boxShadow: "0 24px 60px rgba(0,0,0,0.55)",
          padding: 20,
        }}
        data-testid={testId}
      >
        <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "flex-start" }}>
          <div style={{ minWidth: 0 }}>
            <h2 id={labelId} style={{ fontSize: 17, fontWeight: 800, color: "#fff", margin: 0 }}>
              {title}
            </h2>
            <div style={{ marginTop: 4, color: "#fff", overflowWrap: "anywhere" }}>{subtitle}</div>
          </div>
          <button type="button" className="pi-ghost-button" onClick={onClose} aria-label="Close">
            <X size={14} />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

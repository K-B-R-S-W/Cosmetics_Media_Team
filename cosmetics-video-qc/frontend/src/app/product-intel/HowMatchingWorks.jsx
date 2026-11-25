"use client";

import { createPortal } from "react-dom";
import { X } from "lucide-react";

import { useDialogBehaviour } from "@/app/competitors/useDialogBehaviour";

export default function HowMatchingWorks({ open, onClose }) {
  const { panelRef, onOverlayClick } = useDialogBehaviour(open, onClose);
  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      onClick={onOverlayClick}
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 220,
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
        aria-labelledby="how-matching-title"
        tabIndex={-1}
        style={{
          width: "min(620px, 100%)",
          maxHeight: "calc(100vh - 48px)",
          overflowY: "auto",
          background: "rgba(11,14,20,0.98)",
          border: "1px solid var(--border-subtle)",
          borderRadius: 16,
          boxShadow: "0 24px 60px rgba(0,0,0,0.55)",
          padding: 22,
        }}
        data-testid="how-matching-dialog"
      >
        <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
          <div>
            <h2 id="how-matching-title" style={{ fontSize: 18, fontWeight: 800, color: "#fff" }}>
              How matching works
            </h2>
            <p style={{ marginTop: 6, fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.6 }}>
              Barcode first, then manufacturer code, then brand + normalised name + size + variant.
              Price is never used to decide a match.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            style={{
              width: 30,
              height: 30,
              display: "grid",
              placeItems: "center",
              borderRadius: 8,
              border: "1px solid var(--border-subtle)",
              background: "transparent",
              color: "var(--text-secondary)",
              cursor: "pointer",
              flex: "0 0 30px",
            }}
          >
            <X size={14} />
          </button>
        </div>

        <div style={{ marginTop: 18, display: "grid", gap: 10 }}>
          <div style={{ padding: 14, borderRadius: 12, background: "rgba(56,189,248,0.08)", border: "1px solid rgba(56,189,248,0.25)" }}>
            <div style={{ fontSize: 22, fontWeight: 800, color: "#7dd3fc" }}>72.8%</div>
            <div style={{ fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.6, marginTop: 4 }}>
              Of 497 Strong, unambiguous name-matched pairs that could be checked against barcodes,
              362 had the same barcode and 135 did not. This measures name-versus-barcode agreement,
              not precision.
            </div>
          </div>
          <div style={{ fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.7 }}>
            The sample was one run, three stores that publish GTINs, and a non-random selection. A
            disagreement can be a regional edition difference rather than a wrong match. The figure
            must not be generalised to every store. The first real run recomputes the per-store
            breakdown.
          </div>
          <div style={{ padding: 12, borderRadius: 10, background: "rgba(148,163,184,0.08)", border: "1px solid var(--border-subtle)", fontSize: 12, color: "var(--text-secondary)" }}>
            <strong style={{ color: "#fff" }}>Strict</strong> uses barcode-verified and manually confirmed
            matches. <strong style={{ color: "#fff" }}>Expanded</strong> adds Strong name matches and
            shows a coverage warning.
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

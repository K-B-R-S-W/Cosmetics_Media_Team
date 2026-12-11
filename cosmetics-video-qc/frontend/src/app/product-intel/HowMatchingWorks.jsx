"use client";

import { createPortal } from "react-dom";
import { X } from "lucide-react";

import { useDialogBehaviour } from "@/app/competitors/useDialogBehaviour";

const RULES = [
  {
    title: "Barcode first",
    body: "A valid barcode that is identical on both sides is the strongest evidence, so the pair is matched straight away.",
  },
  {
    title: "Two different valid barcodes mean not the same product",
    body: "If both sides publish a valid barcode and the numbers differ, the pair is never treated as a match, however similar the names look.",
  },
  {
    title: "A name match of 86% or higher, with no conflicts, is confirmed automatically",
    body: "The brand has to agree, the size has to agree (a gram and a millilitre label within 10% count as the same size), and there must be no shade, bundle or product-type conflict. The listing also has to point at only one of our products in that store. A country edition makes no difference.",
  },
  {
    title: "Everything else is reviewed by a person",
    body: "A pair that cannot be settled automatically waits in the Review Queue for someone to confirm or reject it. A person's decision always wins and is never overwritten.",
  },
  {
    title: "Yellow warnings flag a suspect match",
    body: "A yellow tag marks a saved match that may not be the same item. It is a flag only: nothing is changed automatically.",
  },
  {
    title: "Price is never used",
    body: "Prices are shown for context only. They never decide whether two products are the same. Every match is checked by the team.",
  },
];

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
              Product Intel shows verified data only. There is one matching mode, and every
              pair shown was either verified from a barcode or confirmed by a person or a
              rule. Matches are checked by the team.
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
          {RULES.map((rule, index) => (
            <div
              key={rule.title}
              style={{
                padding: 12,
                borderRadius: 10,
                background: "rgba(148,163,184,0.08)",
                border: "1px solid var(--border-subtle)",
              }}
            >
              <div style={{ display: "flex", gap: 8, alignItems: "baseline" }}>
                <span style={{ fontSize: 10, fontWeight: 800, color: "#7dd3fc" }}>{index + 1}</span>
                <strong style={{ fontSize: 12, color: "#fff" }}>{rule.title}</strong>
              </div>
              <div style={{ marginTop: 4, fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.6 }}>
                {rule.body}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}

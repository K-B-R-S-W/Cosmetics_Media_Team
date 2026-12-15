"use client";

import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { SCRAPE_WINDOW_DAYS } from "@/lib/scrapeWindow";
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

export default function ScrapeWindowDialog({
  open,
  value,
  busy = false,
  onChange,
  onConfirm,
  onCancel,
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
        aria-labelledby="scrape-window-title"
        tabIndex={-1}
        style={panelStyle}
        data-testid="scrape-window-dialog"
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px" }}>
          <div>
            <h2 id="scrape-window-title" style={{ fontSize: "17px", fontWeight: "800", color: "#fff" }}>
              Scan Trends Now
            </h2>
            <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "4px" }}>
              Choose how far back the scan looks. Newer posts are kept.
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

        <div role="radiogroup" aria-label="Scan window" style={{ display: "flex", gap: "10px", marginTop: "18px", flexWrap: "wrap" }}>
          {SCRAPE_WINDOW_DAYS.map((days) => (
            <label
              key={days}
              style={{
                display: "flex", alignItems: "center", gap: "7px",
                padding: "9px 12px", borderRadius: "9px", cursor: "pointer",
                border: `1px solid ${Number(value) === days ? "rgba(var(--accent-2-rgb),0.75)" : "var(--border-subtle)"}`,
                background: Number(value) === days ? "rgba(var(--accent-2-rgb),0.16)" : "rgba(255,255,255,0.04)",
                color: "#fff", fontSize: "12px", fontWeight: "700",
              }}
            >
              <input
                type="radio"
                name="scrape-window"
                value={days}
                checked={Number(value) === days}
                onChange={() => onChange(days)}
                data-testid={`scrape-window-${days}`}
                style={{ accentColor: "var(--accent-purple)" }}
              />
              {days} days
            </label>
          ))}
        </div>

        <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "20px" }}>
          <button
            type="button"
            onClick={onCancel}
            data-testid="scrape-window-cancel"
            style={{ ...buttonBase, background: "transparent", border: "1px solid var(--border-subtle)", color: "var(--text-secondary)" }}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            data-testid="scrape-window-confirm"
            style={{
              ...buttonBase,
              background: busy ? "rgba(255,255,255,0.06)" : "linear-gradient(135deg, var(--accent-purple), var(--accent-purple-deep))",
              border: "none", color: "#fff",
              cursor: busy ? "not-allowed" : "pointer",
            }}
          >
            {busy ? "Starting…" : "Scan"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

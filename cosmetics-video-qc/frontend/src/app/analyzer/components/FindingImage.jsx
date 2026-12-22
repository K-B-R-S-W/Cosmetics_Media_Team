"use client";

import { useState } from "react";
import { createPortal } from "react-dom";
import { X, ZoomIn } from "lucide-react";
import { useDialogBehaviour } from "@/app/competitors/useDialogBehaviour";

/** The marked video frame of one issue: a thumbnail that opens larger. */
export default function FindingImage({ src, title, timestamp }) {
  const [open, setOpen] = useState(false);
  const { panelRef, onOverlayClick } = useDialogBehaviour(open, () => setOpen(false));
  const label = `${title}${timestamp ? `, ${timestamp}` : ""}`;

  return (
    <>
      <button
        type="button"
        data-testid="finding-image-button"
        onClick={() => setOpen(true)}
        aria-label={`Enlarge picture: ${label}`}
        style={{
          position: "relative", flexShrink: 0, padding: 0, width: "84px", height: "149px",
          borderRadius: "8px", overflow: "hidden", cursor: "zoom-in",
          border: "1px solid var(--border-subtle)", background: "rgba(0,0,0,0.4)",
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- inline data URI from the report */}
        <img
          src={src}
          alt={`Video frame: ${label}`}
          style={{ display: "block", width: "100%", height: "100%", objectFit: "contain" }}
        />
        <span
          aria-hidden="true"
          style={{
            position: "absolute", right: "4px", bottom: "4px", display: "flex", padding: "4px",
            borderRadius: "6px", background: "rgba(0,0,0,0.65)", color: "#fff",
          }}
        >
          <ZoomIn size={12} />
        </span>
      </button>
      {open && typeof document !== "undefined" && createPortal(
        <div
          onClick={onOverlayClick}
          style={{
            position: "fixed", inset: 0, zIndex: 10000, background: "rgba(0,0,0,0.78)",
            display: "flex", alignItems: "center", justifyContent: "center", padding: "16px",
          }}
        >
          <div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            aria-label={`Picture: ${label}`}
            tabIndex={-1}
            data-testid="finding-image-dialog"
            style={{
              display: "flex", flexDirection: "column", gap: "10px", padding: "14px",
              maxWidth: "calc(100vw - 32px)", maxHeight: "calc(100vh - 32px)",
              borderRadius: "12px", background: "#12121a", border: "1px solid var(--border-subtle)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px" }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: "13px", fontWeight: "700", color: "#fff", overflowWrap: "anywhere" }}>{title}</div>
                {timestamp && (
                  <div style={{ fontSize: "12px", color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>{timestamp}</div>
                )}
              </div>
              <button
                type="button"
                data-testid="finding-image-close"
                onClick={() => setOpen(false)}
                aria-label="Close picture"
                style={{
                  display: "flex", flexShrink: 0, padding: "8px", borderRadius: "8px", cursor: "pointer",
                  background: "transparent", border: "1px solid var(--border-subtle)", color: "var(--text-secondary)",
                }}
              >
                <X size={16} />
              </button>
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element -- inline data URI from the report */}
            <img
              src={src}
              alt={`Video frame: ${label}`}
              style={{ display: "block", minHeight: 0, maxWidth: "100%", maxHeight: "calc(100vh - 120px)", objectFit: "contain", borderRadius: "8px" }}
            />
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

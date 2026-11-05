"use client";

import { useState } from "react";
import { Check, Copy, ExternalLink, X } from "lucide-react";
import { isUrlValue, truncateUrl } from "@/lib/adDetails";
import { useDialogBehaviour } from "./useDialogBehaviour";

const DIALOG_CSS = `
  .ad-dialog-panel {
    width: min(720px, calc(100vw - 32px));
    max-height: calc(100vh - 64px);
    display: flex;
    flex-direction: column;
    background: rgba(11, 14, 20, 0.99);
    border: 1px solid var(--border-subtle);
    border-radius: 14px;
    box-shadow: 0 24px 60px rgba(0,0,0,0.6);
    overflow: hidden;
  }
  .ad-dialog-body { overflow-y: auto; padding: 18px 20px 22px; }
  @media (max-width: 640px) {
    .ad-dialog-panel { width: 100vw; height: 100vh; max-height: 100vh; border-radius: 0; }
  }
`;

function CopyButton({ value }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      } else if (typeof document !== "undefined") {
        const area = document.createElement("textarea");
        area.value = value;
        document.body.appendChild(area);
        area.select();
        document.execCommand("copy");
        document.body.removeChild(area);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch (_) {
      setCopied(false);
    }
  };
  return (
    <button
      type="button"
      onClick={copy}
      aria-label={copied ? "Copied" : "Copy"}
      title={copied ? "Copied" : "Copy"}
      style={{
        background: "rgba(255,255,255,0.05)", border: "1px solid var(--border-subtle)",
        borderRadius: "6px", padding: "3px 6px", cursor: "pointer", color: "var(--text-secondary)",
        display: "inline-flex", alignItems: "center", gap: "4px", fontSize: "10px",
      }}
    >
      {copied ? <Check size={11} color="#10b981" /> : <Copy size={11} />}
    </button>
  );
}

function ValueRow({ field }) {
  const isUrl = field.kind === "url" || isUrlValue(field.value);
  if (!isUrl) {
    return <dd style={{ margin: 0, color: "#fff", wordBreak: "break-word" }}>{field.value}</dd>;
  }
  return (
    <dd style={{ margin: 0, display: "flex", alignItems: "center", gap: "6px", minWidth: 0 }}>
      <span style={{ color: "#fff", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={field.value}>
        {truncateUrl(field.value)}
      </span>
      <CopyButton value={field.value} />
      <a
        href={field.value}
        target="_blank"
        rel="noreferrer"
        aria-label={`Open ${field.label}`}
        style={{ color: "#38bdf8", display: "inline-flex" }}
      >
        <ExternalLink size={11} />
      </a>
    </dd>
  );
}

function ImageGallery({ images }) {
  if (!images.length) return null;
  return (
    <div style={{ marginBottom: "16px" }}>
      <div style={{ fontSize: "10px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase", marginBottom: "6px" }}>
        Images ({images.length})
      </div>
      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
        {images.map((url, index) => (
          <a
            key={url}
            href={url}
            target="_blank"
            rel="noreferrer"
            title="Open original"
            style={{
              width: "104px", height: "104px", borderRadius: "8px", overflow: "hidden",
              border: "1px solid var(--border-subtle)", background: "rgba(0,0,0,0.4)",
              display: "block",
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={url}
              alt={`Creative ${index + 1}`}
              style={{ width: "100%", height: "100%", objectFit: "cover" }}
              onError={(event) => { event.currentTarget.style.display = "none"; }}
            />
          </a>
        ))}
      </div>
    </div>
  );
}

/**
 * The ad Details dialog (P4.1 A2 follow-up): a modal with a fixed header (competitor,
 * status, days running, close) and a scrollable body, replacing the old inline
 * expander. Esc, the overlay and the close button all dismiss it; focus is trapped
 * inside and returns to the button that opened it (see `useDialogBehaviour`).
 */
export default function AdDetailsDialog({ ad, onClose }) {
  const { panelRef, onOverlayClick } = useDialogBehaviour(Boolean(ad), onClose);
  if (!ad) return null;
  const details = ad.details || { groups: [], notProvided: [], images: [] };

  return (
    <div
      onClick={onOverlayClick}
      style={{
        position: "fixed", inset: 0, zIndex: 70,
        background: "rgba(0,0,0,0.66)", backdropFilter: "blur(2px)",
        display: "flex", alignItems: "center", justifyContent: "center", padding: "16px",
      }}
    >
      <style>{DIALOG_CSS}</style>
      <div
        ref={panelRef}
        className="ad-dialog-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ad-details-title"
        tabIndex={-1}
      >
        <div style={{
          display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px",
          padding: "14px 20px", borderBottom: "1px solid var(--border-subtle)",
          background: "rgba(255,255,255,0.02)",
        }}>
          <div style={{ minWidth: 0 }}>
            <h2
              id="ad-details-title"
              style={{
                fontSize: "16px", fontWeight: "800", color: "#fff",
                overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap",
              }}
            >
              {ad.competitor || "Ad"}
            </h2>
            <div style={{ display: "flex", alignItems: "center", gap: "8px", marginTop: "4px", flexWrap: "wrap" }}>
              <span style={{
                fontSize: "10px", fontWeight: "800", textTransform: "uppercase", padding: "3px 7px",
                borderRadius: "6px",
                background: ad.isActive ? "rgba(16,185,129,0.15)" : "rgba(107,114,128,0.15)",
                color: ad.isActive ? "#10b981" : "#9ca3af",
                border: `1px solid ${ad.isActive ? "rgba(16,185,129,0.3)" : "rgba(107,114,128,0.3)"}`,
              }}>
                {ad.isActive ? "ACTIVE" : "INACTIVE"}
              </span>
              <span style={{ fontSize: "11px", color: "var(--text-secondary)" }}>
                {ad.daysRunning === null || ad.daysRunning === undefined
                  ? "days running not known"
                  : `${ad.daysRunning} days running`}
              </span>
              <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                {ad.platform === "tiktok" ? "TikTok Creative Center" : "Meta Ad Library"}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close details"
            style={{
              background: "transparent", border: "1px solid var(--border-subtle)", borderRadius: "8px",
              padding: "6px 8px", cursor: "pointer", color: "var(--text-secondary)",
            }}
          >
            <X size={15} />
          </button>
        </div>

        <div className="ad-dialog-body">
          <ImageGallery images={details.images || []} />
          {ad.adText && (
            <p style={{ fontSize: "13px", color: "var(--text-secondary)", lineHeight: 1.55, marginBottom: "14px" }}>
              {ad.adText}
            </p>
          )}
          <div style={{ display: "grid", gap: "14px" }}>
            {(details.groups || []).map((group) => (
              <div key={group.title}>
                <div style={{ fontSize: "10px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase", marginBottom: "5px" }}>
                  {group.title}
                </div>
                <dl style={{ margin: 0, display: "grid", gridTemplateColumns: "104px 1fr", gap: "4px 10px", fontSize: "12px" }}>
                  {group.fields.map((field) => (
                    <div key={`${group.title}-${field.label}`} style={{ display: "contents" }}>
                      <dt style={{ color: "var(--text-muted)" }}>{field.label}</dt>
                      <ValueRow field={field} />
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
          <div style={{ marginTop: "16px", fontSize: "11px", color: "var(--text-muted)" }}>
            Not provided for Sri Lanka: {(details.notProvided || []).join(", ")}
          </div>
          {details.adLibraryUrl && (
            <a
              href={details.adLibraryUrl}
              target="_blank"
              rel="noreferrer"
              style={{
                marginTop: "10px", fontSize: "11px", fontWeight: "700", color: "#38bdf8",
                display: "inline-flex", alignItems: "center", gap: "4px",
              }}
            >
              Open in Meta Ad Library <ExternalLink size={11} />
            </a>
          )}
        </div>
      </div>
    </div>
  );
}


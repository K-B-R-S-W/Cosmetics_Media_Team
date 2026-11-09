"use client";

import { ExternalLink, Search } from "lucide-react";

/** P8: a Google text ad has no image area; show headline, description and landing domain. */
export default function GoogleTextAdTile({ ad, onOpen }) {
  let domain = "";
  try {
    domain = new URL(ad.landingUrl || "").host;
  } catch (_) {
    domain = String(ad.landingUrl || "").replace(/^https?:\/\//, "").split("/")[0];
  }
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
      aria-label="Open the Google text ad details"
      data-testid="google-text-ad"
      style={{
        minHeight: "150px", borderRadius: "10px", marginBottom: "12px", padding: "14px",
        background: "linear-gradient(135deg, rgba(56,189,248,0.09), rgba(168,85,247,0.09))",
        border: "1px solid var(--border-subtle)", cursor: "pointer",
        display: "flex", flexDirection: "column", gap: "6px",
      }}
    >
      <span style={{
        display: "inline-flex", alignItems: "center", gap: "5px", alignSelf: "flex-start",
        fontSize: "10px", fontWeight: "800", textTransform: "uppercase", letterSpacing: "0.06em",
        color: "#7dd3fc", padding: "3px 7px", borderRadius: "999px",
        background: "rgba(56,189,248,0.12)", border: "1px solid rgba(56,189,248,0.28)",
      }}>
        <Search size={11} /> Google Search ad
      </span>
      <strong style={{ fontSize: "14px", color: "#fff", lineHeight: 1.35 }}>
        {ad.headline || ad.adText || "Google text ad"}
      </strong>
      {ad.description && (
        <span style={{ fontSize: "12px", color: "var(--text-secondary)", lineHeight: 1.45 }}>
          {ad.description}
        </span>
      )}
      {domain && (
        <span style={{ fontSize: "11px", color: "#7dd3fc", display: "inline-flex", alignItems: "center", gap: "4px" }}>
          {domain} <ExternalLink size={10} />
        </span>
      )}
    </div>
  );
}

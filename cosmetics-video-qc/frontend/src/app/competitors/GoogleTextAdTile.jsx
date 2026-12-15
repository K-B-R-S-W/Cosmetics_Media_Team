"use client";

import { useState } from "react";
import { ExternalLink, Search } from "lucide-react";

import { formatAdDate, googleDaysShown, googleSourceLabel } from "@/lib/adDetails";

/**
 * P8/P19 — a Google ad card.
 *
 * P19: the whole card opens the Ads Transparency URL (raw.adUrl, falling back to the
 * stored detail URL) in a new tab; the landing domain is a separate secondary link. A
 * real image is shown when one exists, and the buyer sees first/last/days shown, the
 * surface and the advertiser without opening the popup.
 */
export default function GoogleTextAdTile({ ad, onOpen }) {
  let domain = "";
  try {
    domain = new URL(ad.landingUrl || "").host;
  } catch (_) {
    domain = String(ad.landingUrl || "").replace(/^https?:\/\//, "").split("/")[0];
  }
  const raw = (ad.google && ad.google.raw) || {};
  const transparencyUrl = raw.adUrl || ad.adDetailUrl || null;
  const [failedUrls, setFailedUrls] = useState([]);
  const posterCandidates = [
    ad?.preview?.posterUrl,
    ...(Array.isArray(ad?.preview?.imageUrls) ? ad.preview.imageUrls : []),
    ...(Array.isArray(ad.imageUrls) ? ad.imageUrls : []),
  ].filter((url, index, all) => (
    typeof url === "string"
    && (url.startsWith("http") || url.startsWith("/"))
    && all.indexOf(url) === index
  ));
  const poster = posterCandidates.find((url) => !failedUrls.includes(url)) || null;
  const days = googleDaysShown(ad);
  const facts = [
    ["First shown", formatAdDate(ad.firstShown)],
    ["Last shown", formatAdDate(ad.lastShown)],
    ["Days shown", days === null ? null : String(days)],
    ["Surface", googleSourceLabel(ad)],
    ["Advertiser", ad.advertiserName || null],
  ].filter(([, value]) => value);

  const openTransparency = () => {
    if (transparencyUrl) {
      window.open(transparencyUrl, "_blank", "noopener,noreferrer");
      return;
    }
    onOpen();
  };

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={openTransparency}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          openTransparency();
        }
      }}
      aria-label={transparencyUrl
        ? "Open this ad in the Ads Transparency Center"
        : "Open the Google ad details"}
      data-testid="google-text-ad"
      style={{
        minHeight: "150px", borderRadius: "10px", marginBottom: "12px", padding: "14px",
        background: "linear-gradient(135deg, rgba(56,189,248,0.09), rgba(var(--accent-2-rgb),0.09))",
        border: "1px solid var(--border-subtle)", cursor: "pointer",
        display: "flex", flexDirection: "column", gap: "6px", minWidth: 0,
      }}
    >
      {poster && (
        <img
          src={poster}
          alt=""
          loading="lazy"
          data-testid="google-ad-image"
          onError={() => setFailedUrls((previous) => (
            previous.includes(poster) ? previous : [...previous, poster]
          ))}
          style={{
            width: "100%", height: "132px", objectFit: "cover", borderRadius: "8px",
            border: "1px solid var(--border-subtle)", marginBottom: "4px",
          }}
        />
      )}
      <span style={{
        display: "inline-flex", alignItems: "center", gap: "5px", alignSelf: "flex-start",
        fontSize: "10px", fontWeight: "800", textTransform: "uppercase", letterSpacing: "0.06em",
        color: "#7dd3fc", padding: "3px 7px", borderRadius: "999px",
        background: "rgba(56,189,248,0.12)", border: "1px solid rgba(56,189,248,0.28)",
      }}>
        <Search size={11} /> {googleSourceLabel(ad)}
      </span>
      <strong style={{ fontSize: "14px", color: "#fff", lineHeight: 1.35, overflowWrap: "anywhere", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
        {ad.headline || ad.adText || "Google text ad"}
      </strong>
      {ad.description && (
        <span style={{ fontSize: "12px", color: "var(--text-secondary)", lineHeight: 1.45, overflowWrap: "anywhere", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
          {ad.description}
        </span>
      )}
      {facts.length > 0 && (
        <dl
          data-testid="google-ad-facts"
          style={{
            display: "grid", gridTemplateColumns: "minmax(72px, auto) minmax(0, 1fr)",
            gap: "2px 8px", margin: "4px 0 0", fontSize: "11px", lineHeight: 1.4,
          }}
        >
          {facts.map(([label, value]) => (
            <div key={label} style={{ display: "contents" }}>
              <dt style={{ color: "var(--text-muted)" }}>{label}</dt>
              <dd style={{ margin: 0, color: "var(--text-secondary)", overflowWrap: "anywhere" }}>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap", marginTop: "auto" }}>
        {domain && (
          <a
            href={ad.landingUrl}
            target="_blank"
            rel="noreferrer"
            onClick={(event) => event.stopPropagation()}
            data-testid="google-landing-link"
            style={{ fontSize: "10px", color: "var(--text-muted)", display: "inline-flex", alignItems: "center", gap: "3px" }}
          >
            {raw.landingDomain || domain} <ExternalLink size={9} />
          </a>
        )}
        {transparencyUrl && (
          <span style={{ fontSize: "10px", color: "#7dd3fc", fontWeight: "700", marginLeft: "auto" }}>
            Open in Transparency Center
          </span>
        )}
      </div>
    </div>
  );
}

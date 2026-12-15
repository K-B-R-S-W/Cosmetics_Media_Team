"use client";

import { useState } from "react";
import {
  AtSign, Check, ChevronLeft, ChevronRight, Copy, ExternalLink, Facebook,
  Film, Globe, ImageOff, Instagram, MessageCircle, Play,
} from "lucide-react";
import { truncateText } from "@/lib/adDetails";

/** The shared dialog shell CSS (P4.2), also used by the organic post dialog. */
export const DIALOG_CSS = `
  .ad-dialog-overlay {
    position: fixed; inset: 0; z-index: 200;
    display: flex; align-items: center; justify-content: center;
    padding: 24px; background: rgba(3, 5, 9, 0.72);
    animation: ad-dialog-fade 170ms ease-out;
  }
  .ad-dialog-panel {
    width: min(760px, calc(100vw - 32px));
    max-height: calc(100vh - 64px);
    display: flex; flex-direction: column;
    background: rgba(11, 14, 20, 0.99);
    border: 1px solid var(--border-subtle);
    border-radius: 14px;
    box-shadow: 0 24px 60px rgba(0,0,0,0.6);
    overflow: hidden;
    animation: ad-dialog-in 190ms ease-out;
  }
  .ad-dialog-body { overflow-y: auto; padding: 16px 20px 20px; }
  .ad-dialog-header { position: sticky; top: 0; z-index: 2; }
  .ad-dialog-footer { border-top: 1px solid var(--border-subtle); background: rgba(11,14,20,0.99); }
  .ad-copy-text {
    font-family: "Iskoola Pota", "Nirmala UI", "Noto Sans Sinhala", system-ui, sans-serif;
    line-height: 1.75;
  }
  .ad-copy-clamped { max-height: 10.5em; overflow: hidden; }
  @keyframes ad-dialog-fade { from { opacity: 0; } to { opacity: 1; } }
  @keyframes ad-dialog-in { from { opacity: 0; transform: translateY(8px) scale(0.99); } to { opacity: 1; transform: none; } }
  @keyframes ad-dialog-sheet { from { transform: translateY(24px); } to { transform: none; } }
  @media (max-width: 640px) {
    .ad-dialog-overlay { padding: 0; align-items: flex-end; }
    .ad-dialog-panel {
      width: 100vw; height: 100%; max-height: 100%;
      border-radius: 14px 14px 0 0;
      animation: ad-dialog-sheet 190ms ease-out;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .ad-dialog-overlay, .ad-dialog-panel { animation: none !important; }
  }
`;

export function CopyButton({ value, label = "Copy" }) {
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
      aria-label={copied ? "Copied" : label}
      title={copied ? "Copied" : label}
      style={{
        background: "rgba(255,255,255,0.05)", border: "1px solid var(--border-subtle)",
        borderRadius: "6px", padding: "3px 7px", cursor: "pointer", color: "var(--text-secondary)",
        display: "inline-flex", alignItems: "center", gap: "4px", fontSize: "10px", fontWeight: "700",
      }}
    >
      {copied ? <Check size={11} color="#10b981" /> : <Copy size={11} />}
      <span>{copied ? "Copied" : label}</span>
    </button>
  );
}

export function StatTile({ label, value, title }) {
  return (
    <div
      title={title || undefined}
      style={{
        padding: "9px 11px", borderRadius: "10px",
        background: "rgba(255,255,255,0.03)", border: "1px solid var(--border-subtle)",
      }}
    >
      <div style={{ fontSize: "9px", fontWeight: "800", letterSpacing: "0.06em", color: "var(--text-muted)", textTransform: "uppercase" }}>
        {label}
      </div>
      <div style={{ fontSize: "13px", fontWeight: "700", color: "#fff", marginTop: "2px" }}>{value}</div>
    </div>
  );
}

const PLATFORM_ICONS = {
  facebook: Facebook,
  instagram: Instagram,
  threads: AtSign,
  whatsapp: MessageCircle,
  messenger: MessageCircle,
};

export function PlatformChip({ chip }) {
  const Icon = PLATFORM_ICONS[chip.key] || Globe;
  return (
    <span style={{
      display: "inline-flex", alignItems: "center", gap: "4px",
      fontSize: "10px", fontWeight: "700", padding: "2px 7px", borderRadius: "999px",
      background: "rgba(255,255,255,0.05)", border: "1px solid var(--border-subtle)",
      color: "var(--text-secondary)",
    }}>
      <Icon size={10} />
      {chip.label}
    </span>
  );
}

export const thumbnailButtonStyle = {
  background: "rgba(255,255,255,0.05)", border: "1px solid var(--border-subtle)",
  borderRadius: "6px", color: "var(--text-secondary)", cursor: "pointer",
  display: "grid", placeItems: "center", width: "26px", height: "26px", flex: "0 0 auto",
};

export const pillStyle = {
  fontSize: "11px", fontWeight: "700", padding: "3px 9px", borderRadius: "999px",
  background: "rgba(255,255,255,0.04)", border: "1px solid var(--border-subtle)",
  color: "var(--text-secondary)",
};

/**
 * The shared media hero.
 *
 * P7: failed images are dropped from the strip, a cached poster is preferred, and a
 * TikTok video that cannot play shows its cover with a play badge that opens the TikTok
 * page - never "Preview expired - open in Ad Library".
 */
export function Hero({
  preview, videoUrl, adLibraryUrl, onImageIndex, imageIndex,
  videoMode = false, fallbackText, fallbackUrl, fallbackLinkLabel, durationLabel,
  failureText, videoUnavailableText = "Video ad - preview unavailable",
  fallbackUrls = [],
}) {
  const [failedUrls, setFailedUrls] = useState([]);
  const [videoFailed, setVideoFailed] = useState(false);
  const allImages = preview.imageUrls || [];
  const images = allImages.filter((url) => !failedUrls.includes(url));
  const fallbackImages = (fallbackUrls || [])
    .filter((url) => !failedUrls.includes(url) && !images.includes(url));
  const posterCandidate = images[imageIndex] || preview.posterUrl || null;
  const poster = (posterCandidate && !failedUrls.includes(posterCandidate) ? posterCandidate : null)
    || fallbackImages[0]
    || null;
  const isVideo = preview.kind === "video" || (preview.videoUrls || []).length > 0;
  const fallbackLink = fallbackUrl || adLibraryUrl;
  const failedMessage = failureText || fallbackText || "Preview expired - open in Ad Library";
  const showVideo = videoMode && videoUrl && poster && !videoFailed;

  const markFailed = (url) => {
    setFailedUrls((previous) => (previous.includes(url) ? previous : [...previous, url]));
  };

  return (
    <div style={{ marginBottom: "14px" }}>
      <div style={{
        position: "relative", width: "100%", maxHeight: "45vh", aspectRatio: "16 / 10",
        borderRadius: "12px", overflow: "hidden", background: "rgba(0,0,0,0.45)",
        border: "1px solid var(--border-subtle)",
      }}>
        {showVideo ? (
          <video
            controls
            preload="none"
            poster={poster}
            src={videoUrl}
            onError={() => setVideoFailed(true)}
            style={{ width: "100%", height: "100%", objectFit: "contain", display: "block", background: "#000" }}
          />
        ) : poster ? (
          <img
            src={poster}
            alt={isVideo ? "Video preview" : "Ad creative"}
            onError={() => markFailed(poster)}
            style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }}
          />
        ) : (
          <div style={{
            width: "100%", height: "100%", display: "flex", flexDirection: "column",
            alignItems: "center", justifyContent: "center", gap: "10px", color: "var(--text-muted)",
            background: "linear-gradient(135deg, rgba(56,189,248,0.06), rgba(var(--accent-2-rgb),0.06))",
          }}>
            {isVideo ? <Film size={28} /> : <ImageOff size={28} />}
            <span style={{ fontSize: "11px", fontWeight: "600", textAlign: "center", padding: "0 14px" }}>
              {failedUrls.length
                ? failedMessage
                : (isVideo ? videoUnavailableText : "No preview captured")}
            </span>
            {fallbackLink && (
              <a
                href={fallbackLink}
                target="_blank"
                rel="noreferrer"
                style={{ fontSize: "11px", fontWeight: "700", color: "#38bdf8" }}
              >
                {fallbackLinkLabel || "Open in Ad Library"}
              </a>
            )}
          </div>
        )}

        {isVideo && poster && (videoFailed || !videoUrl) && fallbackLink && (
          <a
            href={fallbackLink}
            target="_blank"
            rel="noreferrer"
            aria-label={fallbackLinkLabel || "Open the video"}
            style={{
              position: "absolute", inset: 0, display: "grid", placeItems: "center",
              background: "rgba(0,0,0,0.28)", textDecoration: "none",
            }}
          >
            <span style={{
              width: "54px", height: "54px", borderRadius: "50%",
              background: "rgba(0,0,0,0.6)", border: "1px solid rgba(255,255,255,0.55)",
              display: "grid", placeItems: "center",
            }}>
              <Play size={22} color="#fff" fill="#fff" />
            </span>
          </a>
        )}

        {isVideo && videoUrl && poster && !videoFailed && !videoMode && (
          <a
            href={videoUrl}
            target="_blank"
            rel="noreferrer"
            aria-label="Open the video in a new tab"
            style={{
              position: "absolute", inset: 0, display: "grid", placeItems: "center",
              background: "rgba(0,0,0,0.28)", textDecoration: "none",
            }}
          >
            <span style={{
              width: "54px", height: "54px", borderRadius: "50%",
              background: "rgba(0,0,0,0.6)", border: "1px solid rgba(255,255,255,0.55)",
              display: "grid", placeItems: "center",
            }}>
              <Play size={22} color="#fff" fill="#fff" />
            </span>
          </a>
        )}

        {durationLabel && (
          <span style={{
            position: "absolute", bottom: "8px", left: "8px",
            fontSize: "10px", fontWeight: "800", padding: "2px 7px", borderRadius: "999px",
            background: "rgba(0,0,0,0.72)", color: "#fff", border: "1px solid rgba(255,255,255,0.25)",
          }}>
            {durationLabel}
          </span>
        )}
      </div>

      {images.length > 1 && (
        <div style={{ display: "flex", alignItems: "center", gap: "8px", marginTop: "8px" }}>
          <button
            type="button"
            onClick={() => onImageIndex((imageIndex - 1 + images.length) % images.length)}
            aria-label="Previous image"
            style={thumbnailButtonStyle}
          >
            <ChevronLeft size={13} />
          </button>
          <div style={{ display: "flex", gap: "6px", overflowX: "auto" }}>
            {images.map((url, index) => (
              <button
                key={url}
                type="button"
                onClick={() => onImageIndex(index)}
                aria-label={`Show image ${index + 1}`}
                aria-pressed={index === imageIndex}
                style={{
                  padding: 0, border: index === imageIndex ? "1px solid #38bdf8" : "1px solid var(--border-subtle)",
                  borderRadius: "6px", overflow: "hidden", background: "transparent", cursor: "pointer",
                  width: "54px", height: "38px", flex: "0 0 auto",
                }}
              >
                <img
                  src={url}
                  alt=""
                  onError={() => markFailed(url)}
                  style={{ width: "100%", height: "100%", objectFit: "cover" }}
                />
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => onImageIndex((imageIndex + 1) % images.length)}
            aria-label="Next image"
            style={thumbnailButtonStyle}
          >
            <ChevronRight size={13} />
          </button>
          <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>
            {imageIndex + 1} / {images.length}
          </span>
        </div>
      )}
    </div>
  );
}

export function Card({ title, action, children }) {
  return (
    <section style={{
      padding: "12px 14px", borderRadius: "12px", marginBottom: "12px",
      background: "rgba(255,255,255,0.02)", border: "1px solid var(--border-subtle)",
    }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", marginBottom: "8px" }}>
        <h3 style={{ fontSize: "10px", fontWeight: "800", letterSpacing: "0.06em", color: "var(--text-muted)", textTransform: "uppercase" }}>
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}

export function LinkRow({ label, url }) {
  let host = "";
  let path = String(url || "");
  try {
    const parsed = new URL(url);
    host = parsed.host;
    path = `${parsed.pathname}${parsed.search}`;
  } catch (_) {
    // Keep the raw value when it is not a parseable URL.
  }
  return (
    <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0, flexWrap: "wrap" }}>
      <span style={{
        fontSize: "10px", fontWeight: "800", color: "var(--text-muted)", textTransform: "uppercase",
        letterSpacing: "0.05em", minWidth: "72px",
      }}>
        {label}
      </span>
      <span
        title={url}
        style={{ fontSize: "12px", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
      >
        {host && <strong style={{ color: "#7dd3fc" }}>{host}</strong>}
        <span style={{ color: "var(--text-secondary)" }}>{truncateText(path, 56)}</span>
      </span>
      <CopyButton value={url} label="Copy link" />
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        aria-label={`Open ${label}`}
        style={{ color: "#38bdf8", display: "inline-flex" }}
      >
        <ExternalLink size={12} />
      </a>
    </div>
  );
}

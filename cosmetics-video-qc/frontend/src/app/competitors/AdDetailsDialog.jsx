"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AtSign, Check, ChevronDown, ChevronLeft, ChevronRight, Copy, ExternalLink,
  Facebook, Film, Globe, ImageOff, Instagram, MessageCircle, Play, X,
} from "lucide-react";
import {
  adCallToAction,
  adPreview,
  adStatTiles,
  adTechnicalRows,
  adWhere,
  isUrlValue,
  platformChips,
  truncateUrl,
} from "@/lib/adDetails";
import { useDialogBehaviour } from "./useDialogBehaviour";

/**
 * The ad Details dialog (P4.2 STEP 4).
 *
 * Redesigned around what a media buyer actually checks: a sticky header with the brand,
 * status and platforms, the poster (never an MP4 in an <img>), four stat tiles, the ad
 * copy with a copy button and Show more, the CTA and landing link, where it runs, a
 * collapsed Technical details section, one muted "not provided for Sri Lanka" line, and a
 * sticky footer with Open in Ad Library, Copy ad id and Previous/Next.
 *
 * The behaviour (Esc, overlay click, Tab trap, focus return, page scroll lock) is the
 * existing useDialogBehaviour hook and is unchanged.
 */
const DIALOG_CSS = `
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

function CopyButton({ value, label = "Copy" }) {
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

function StatTile({ label, value }) {
  return (
    <div style={{
      padding: "9px 11px", borderRadius: "10px",
      background: "rgba(255,255,255,0.03)", border: "1px solid var(--border-subtle)",
    }}>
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

function PlatformChip({ chip }) {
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

/** The hero: poster/image at its natural ratio, a play badge for video, thumbnails. */
function Hero({ preview, videoUrl, adLibraryUrl, onImageIndex, imageIndex }) {
  const [failed, setFailed] = useState(false);
  const images = preview.imageUrls || [];
  const poster = images[imageIndex] || preview.posterUrl || null;
  const isVideo = preview.kind === "video" || (preview.videoUrls || []).length > 0;

  return (
    <div style={{ marginBottom: "14px" }}>
      <div style={{
        position: "relative", width: "100%", maxHeight: "45vh", aspectRatio: "16 / 10",
        borderRadius: "12px", overflow: "hidden", background: "rgba(0,0,0,0.45)",
        border: "1px solid var(--border-subtle)",
      }}>
        {poster && !failed ? (
          <img
            src={poster}
            alt={isVideo ? "Video preview" : "Ad creative"}
            onError={() => setFailed(true)}
            style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }}
          />
        ) : (
          <div style={{
            width: "100%", height: "100%", display: "flex", flexDirection: "column",
            alignItems: "center", justifyContent: "center", gap: "10px", color: "var(--text-muted)",
            background: "linear-gradient(135deg, rgba(56,189,248,0.06), rgba(168,85,247,0.06))",
          }}>
            {isVideo ? <Film size={28} /> : <ImageOff size={28} />}
            <span style={{ fontSize: "11px", fontWeight: "600" }}>
              {failed
                ? "Preview expired - open in Ad Library"
                : (isVideo ? "Video ad - preview unavailable" : "No preview captured")}
            </span>
            {adLibraryUrl && (
              <a
                href={adLibraryUrl}
                target="_blank"
                rel="noreferrer"
                style={{ fontSize: "11px", fontWeight: "700", color: "#38bdf8" }}
              >
                Open in Ad Library
              </a>
            )}
          </div>
        )}

        {isVideo && videoUrl && poster && !failed && (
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
                <img src={url} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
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

const thumbnailButtonStyle = {
  background: "rgba(255,255,255,0.05)", border: "1px solid var(--border-subtle)",
  borderRadius: "6px", color: "var(--text-secondary)", cursor: "pointer",
  display: "grid", placeItems: "center", width: "26px", height: "26px", flex: "0 0 auto",
};

/** A small titled card used by the body sections. */
function Card({ title, action, children }) {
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

/** The main dialog. `siblings` is the competitor's ad list, for Previous/Next. */
export default function AdDetailsDialog({ ad, onClose, siblings = [], onNavigate }) {
  const { panelRef, onOverlayClick } = useDialogBehaviour(Boolean(ad), onClose);
  const [imageIndex, setImageIndex] = useState(0);
  const [copiedId, setCopiedId] = useState(false);
  const [showAllText, setShowAllText] = useState(false);
  const [technicalOpen, setTechnicalOpen] = useState(false);
  const copyTimer = useRef(null);

  const index = ad ? siblings.findIndex((item) => item.id === ad.id) : -1;
  const previousAd = index > 0 ? siblings[index - 1] : null;
  const nextAd = index >= 0 && index < siblings.length - 1 ? siblings[index + 1] : null;

  useEffect(() => {
    setImageIndex(0);
    setShowAllText(false);
    setTechnicalOpen(false);
    setCopiedId(false);
  }, [ad?.id]);

  useEffect(() => {
    if (!ad) return undefined;
    const onKeyDown = (event) => {
      if (event.key === "ArrowLeft" && previousAd && onNavigate) {
        event.preventDefault();
        onNavigate(previousAd);
      }
      if (event.key === "ArrowRight" && nextAd && onNavigate) {
        event.preventDefault();
        onNavigate(nextAd);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [ad, previousAd, nextAd, onNavigate]);

  useEffect(() => () => {
    if (copyTimer.current) clearTimeout(copyTimer.current);
  }, []);

  const details = ad?.details || { groups: [], notProvided: [], images: [] };
  // P4.2 STEP 4: the API's own preview wins (it already applied the cached poster),
  // then the copy inside the details payload, then a local recomputation.
  const preview = useMemo(
    () => ad?.preview || details.preview || adPreview({}, ad || {}),
    [ad, details],
  );
  const tiles = useMemo(() => adStatTiles(ad || {}), [ad]);
  const chips = useMemo(() => platformChips(ad?.publisherPlatforms || []), [ad]);
  const technical = useMemo(() => adTechnicalRows(details), [details]);
  const where = useMemo(() => adWhere(details), [details]);
  const { cta, landingUrl } = useMemo(() => adCallToAction(ad || {}, details), [ad, details]);

  if (!ad) return null;

  const isActive = ad.isActive !== false;
  const adId = String(ad.adArchiveId || ad.id || "");
  const copyAdId = async () => {
    try {
      await navigator?.clipboard?.writeText(adId);
    } catch (_) {
      // The Copy button is a convenience; the id is visible in Technical details.
    }
    setCopiedId(true);
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopiedId(false), 1500);
  };
  const running = tiles.find((tile) => tile.label === "Running");

  // P4.2 STEP 4: render into <body>, so `position: fixed` really means the viewport.
  // Inside .main-content the overlay was confined to the content column (the sidebar was
  // never dimmed and the 390px sheet was cut off at the sidebar edge).
  if (typeof document === "undefined") return null;
  return createPortal(
    <div onClick={onOverlayClick} style={{ position: "fixed", inset: 0, zIndex: 200 }} className="ad-dialog-overlay">
      <style>{DIALOG_CSS}</style>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ad-details-title"
        tabIndex={-1}
        className="ad-dialog-panel"
      >
        <div className="ad-dialog-header" style={{
          padding: "14px 18px 12px", borderBottom: "1px solid var(--border-subtle)",
          background: "rgba(11,14,20,0.99)",
        }}>
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "12px" }}>
            <div style={{ minWidth: 0 }}>
              <h2 id="ad-details-title" style={{ fontSize: "19px", fontWeight: "800", color: "#fff", lineHeight: 1.2 }}>
                {ad.competitor || "Ad"}
              </h2>
              <div style={{ display: "flex", alignItems: "center", gap: "7px", marginTop: "6px", flexWrap: "wrap" }}>
                <span style={{
                  fontSize: "10px", fontWeight: "800", textTransform: "uppercase", padding: "3px 8px",
                  borderRadius: "999px",
                  background: isActive ? "rgba(16,185,129,0.15)" : "rgba(107,114,128,0.18)",
                  color: isActive ? "#10b981" : "#9ca3af",
                  border: `1px solid ${isActive ? "rgba(16,185,129,0.35)" : "rgba(107,114,128,0.35)"}`,
                }}>
                  {isActive ? "Active" : "Stopped"}
                </span>
                {running && (
                  <span style={{ fontSize: "11px", fontWeight: "600", color: "var(--text-secondary)" }}>
                    {running.value} running
                  </span>
                )}
                {chips.map((chip) => <PlatformChip key={chip.key} chip={chip} />)}
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close details"
              style={{
                background: "transparent", border: "1px solid var(--border-subtle)", borderRadius: "8px",
                padding: "6px 8px", cursor: "pointer", color: "var(--text-secondary)", flex: "0 0 auto",
              }}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="ad-dialog-body">
          <Hero
            preview={preview}
            videoUrl={(preview.videoUrls || [])[0] || null}
            adLibraryUrl={details.adLibraryUrl}
            imageIndex={Math.min(imageIndex, Math.max((preview.imageUrls || []).length - 1, 0))}
            onImageIndex={setImageIndex}
          />

          {tiles.length > 0 && (
            <div style={{
              display: "grid", gridTemplateColumns: `repeat(${Math.min(tiles.length, 4)}, minmax(0, 1fr))`,
              gap: "8px", marginBottom: "14px",
            }}>
              {tiles.map((tile) => <StatTile key={tile.label} label={tile.label} value={tile.value} />)}
            </div>
          )}

          {ad.adText && (
            <Card title="Ad copy" action={<CopyButton value={ad.adText} label="Copy AD" />}>
              <p
                className={`ad-copy-text${showAllText ? "" : " ad-copy-clamped"}`}
                style={{ fontSize: "13px", color: "var(--text-secondary)", margin: 0, whiteSpace: "pre-wrap" }}
              >
                {ad.adText}
              </p>
              {ad.adText.length > 220 && (
                <button
                  type="button"
                  onClick={() => setShowAllText((value) => !value)}
                  style={{
                    marginTop: "6px", background: "transparent", border: "none", color: "#38bdf8",
                    fontSize: "11px", fontWeight: "700", cursor: "pointer", padding: 0,
                  }}
                >
                  {showAllText ? "Show less" : "Show more"}
                </button>
              )}
            </Card>
          )}

          {(cta || landingUrl) && (
            <Card title="Call to action and landing link">
              <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                {cta && (
                  <span style={{
                    fontSize: "11px", fontWeight: "800", padding: "3px 9px", borderRadius: "999px",
                    background: "rgba(244,63,94,0.15)", color: "var(--accent-pink)",
                    border: "1px solid rgba(244,63,94,0.35)",
                  }}>
                    {cta}
                  </span>
                )}
                {landingUrl && (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", minWidth: 0 }}>
                    <span
                      title={landingUrl}
                      style={{ fontSize: "12px", color: "#fff", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                    >
                      {truncateUrl(landingUrl)}
                    </span>
                    <CopyButton value={landingUrl} label="Copy link" />
                    <a
                      href={landingUrl}
                      target="_blank"
                      rel="noreferrer"
                      aria-label="Open the landing link"
                      style={{ color: "#38bdf8", display: "inline-flex" }}
                    >
                      <ExternalLink size={12} />
                    </a>
                  </span>
                )}
              </div>
            </Card>
          )}

          {where.length > 0 && (
            <Card title="Where it runs">
              <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                {where.map((row) => (
                  <span
                    key={row.label}
                    style={{
                      fontSize: "11px", padding: "2px 8px", borderRadius: "999px",
                      background: "rgba(255,255,255,0.04)", border: "1px solid var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <span style={{ color: "var(--text-muted)" }}>{row.label}: </span>
                    {row.value}
                  </span>
                ))}
              </div>
            </Card>
          )}

          {technical.length > 0 && (
            <section style={{
              borderRadius: "12px", marginBottom: "12px",
              background: "rgba(255,255,255,0.02)", border: "1px solid var(--border-subtle)",
            }}>
              <button
                type="button"
                onClick={() => setTechnicalOpen((value) => !value)}
                aria-expanded={technicalOpen}
                style={{
                  width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between",
                  padding: "12px 14px", background: "transparent", border: "none", cursor: "pointer",
                  color: "var(--text-muted)", fontSize: "10px", fontWeight: "800",
                  letterSpacing: "0.06em", textTransform: "uppercase",
                }}
              >
                Technical details
                <ChevronDown
                  size={14}
                  style={{ transform: technicalOpen ? "rotate(180deg)" : "none", transition: "transform 150ms ease" }}
                />
              </button>
              {technicalOpen && (
                <dl style={{
                  margin: 0, padding: "0 14px 12px", display: "grid",
                  gridTemplateColumns: "minmax(96px, 140px) 1fr", gap: "5px 12px", fontSize: "12px",
                }}>
                  {technical.map((row) => (
                    <div key={row.label} style={{ display: "contents" }}>
                      <dt style={{ color: "var(--text-muted)" }}>{row.label}</dt>
                      <dd style={{ margin: 0, color: "#fff", wordBreak: "break-word" }}>
                        {row.kind === "url" || isUrlValue(row.value) ? truncateUrl(row.value) : row.value}
                      </dd>
                    </div>
                  ))}
                </dl>
              )}
            </section>
          )}

          <p style={{ fontSize: "11px", color: "var(--text-muted)", lineHeight: 1.6, margin: 0 }}>
            Not provided for Sri Lanka:{" "}
            {(details.notProvided || []).join(", ") || "spend, reach, impressions, likes, comments, shares"}.
          </p>
        </div>

        <div className="ad-dialog-footer" style={{
          padding: "10px 14px", display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap",
        }}>
          {details.adLibraryUrl ? (
            <a
              href={details.adLibraryUrl}
              target="_blank"
              rel="noreferrer"
              style={{
                display: "inline-flex", alignItems: "center", gap: "6px", padding: "8px 13px",
                borderRadius: "9px", background: "linear-gradient(135deg, #0284c7, #0369a1)",
                color: "#fff", fontSize: "12px", fontWeight: "700", textDecoration: "none",
              }}
            >
              Open {details.platform === "tiktok" ? "on TikTok" : "in Ad Library"} <ExternalLink size={12} />
            </a>
          ) : null}
          <button
            type="button"
            onClick={copyAdId}
            style={{
              display: "inline-flex", alignItems: "center", gap: "6px", padding: "8px 12px",
              borderRadius: "9px", border: "1px solid var(--border-subtle)", background: "rgba(255,255,255,0.05)",
              color: "#fff", fontSize: "12px", fontWeight: "700", cursor: "pointer",
            }}
          >
            {copiedId ? <Check size={12} color="#10b981" /> : <Copy size={12} />}
            {copiedId ? "Copied" : "Copy ad id"}
          </button>
          <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: "6px" }}>
            <button
              type="button"
              onClick={() => previousAd && onNavigate?.(previousAd)}
              disabled={!previousAd}
              aria-label="Previous ad"
              style={footerNavStyle(!previousAd)}
            >
              <ChevronLeft size={13} /> Previous
            </button>
            <button
              type="button"
              onClick={() => nextAd && onNavigate?.(nextAd)}
              disabled={!nextAd}
              aria-label="Next ad"
              style={footerNavStyle(!nextAd)}
            >
              Next <ChevronRight size={13} />
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function footerNavStyle(disabled) {
  return {
    display: "inline-flex", alignItems: "center", gap: "4px", padding: "8px 11px",
    borderRadius: "9px", border: "1px solid var(--border-subtle)",
    background: disabled ? "rgba(255,255,255,0.02)" : "rgba(255,255,255,0.06)",
    color: disabled ? "var(--text-muted)" : "#fff", fontSize: "11px", fontWeight: "700",
    cursor: disabled ? "not-allowed" : "pointer",
  };
}

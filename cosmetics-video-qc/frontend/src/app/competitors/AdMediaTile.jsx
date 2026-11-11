"use client";

import { useState } from "react";
import { Film, ImageOff, Play } from "lucide-react";

/**
 * The media area of one ad card (P4.2 STEP 2b).
 *
 * A video ad used to put its MP4 into an <img>, which cannot decode, so the card showed
 * an empty black box. Now the tile renders by kind:
 *   - image / carousel: the poster image
 *   - video: the poster with a play badge, or a designed placeholder when Meta gave no
 *     cover image ("Video ad - preview unavailable")
 *   - a broken/expired image: the same placeholder with "Preview expired - open in Ad
 *     Library"
 * The aspect ratio is reserved, so nothing shifts when the image arrives, and the whole
 * tile opens the Details dialog (never a new tab).
 */
export default function AdMediaTile({ ad, onOpen, height = 180 }) {
  const preview = ad.preview || { kind: "none", posterUrl: null, imageUrls: [], videoUrls: [] };
  const [failed, setFailed] = useState(false);
  // P25: keep the whole creative visible; clamp its natural ratio to 4:5..16:9.
  const [ratio, setRatio] = useState("16 / 10");
  const showImage = Boolean(preview.posterUrl) && !failed && preview.kind !== "none";
  const isVideo = preview.kind === "video" || (preview.videoUrls || []).length > 0;

  const label = preview.posterUrl
    ? `Open the details of this ${isVideo ? "video" : "image"} ad`
    : "Open the details of this ad";

  const isTikTok = ad.platform === "tiktok";
  let message = isTikTok ? (isVideo ? "Video ad" : "Image unavailable") : "No preview captured";
  if (isVideo) message = isTikTok ? "Video ad" : "Video ad - preview unavailable";
  if (failed) message = isTikTok
    ? (isVideo ? "Video ad" : "Image unavailable")
    : "Preview expired - open in Ad Library";

  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={label}
      data-testid="ad-media"
      data-ad-id={ad.id}
      data-media-kind={preview.kind}
      style={{
        display: "block",
        width: "100%",
        padding: 0,
        marginBottom: "12px",
        border: "1px solid var(--border-subtle)",
        borderRadius: "8px",
        overflow: "hidden",
        background: "rgba(0,0,0,0.4)",
        cursor: "pointer",
        position: "relative",
        aspectRatio: ratio,
        maxHeight: `${height}px`,
        background: "#0b0b0d",
      }}
    >
      {showImage ? (
        <img
          src={preview.posterUrl}
          alt={isVideo ? "Video preview" : "Ad creative"}
          onError={() => setFailed(true)}
          onLoad={(event) => {
            const { naturalWidth, naturalHeight } = event.currentTarget;
            if (!naturalWidth || !naturalHeight) return;
            const value = Math.min(16 / 9, Math.max(4 / 5, naturalWidth / naturalHeight));
            setRatio(String(value));
          }}
          style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }}
        />
      ) : (
        <div
          style={{
            width: "100%",
            height: "100%",
            minHeight: `${height - 2}px`,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: "8px",
            color: "var(--text-muted)",
            background: "linear-gradient(135deg, rgba(56,189,248,0.06), rgba(168,85,247,0.06))",
          }}
        >
          {failed ? <ImageOff size={26} /> : isVideo ? <Film size={26} /> : <ImageOff size={26} />}
          <span style={{ fontSize: "11px", fontWeight: "600" }}>{message}</span>
        </div>
      )}

      {isVideo && showImage && (
        <>
          <span
            aria-hidden="true"
            style={{
              position: "absolute", inset: 0, display: "grid", placeItems: "center",
              background: "rgba(0,0,0,0.25)",
            }}
          >
            <span
              style={{
                width: "44px", height: "44px", borderRadius: "50%",
                background: "rgba(0,0,0,0.55)", border: "1px solid rgba(255,255,255,0.5)",
                display: "grid", placeItems: "center",
              }}
            >
              <Play size={18} color="#fff" fill="#fff" />
            </span>
          </span>
          <span
            style={{
              position: "absolute", top: "8px", left: "8px",
              fontSize: "10px", fontWeight: "800", letterSpacing: "0.02em",
              padding: "2px 7px", borderRadius: "999px",
              background: "rgba(0,0,0,0.65)", color: "#fff",
              border: "1px solid rgba(255,255,255,0.25)",
            }}
          >
            VIDEO
          </span>
        </>
      )}

      {preview.kind === "carousel" && (preview.imageUrls || []).length > 1 && (
        <span
          style={{
            position: "absolute", top: "8px", right: "8px",
            fontSize: "10px", fontWeight: "800",
            padding: "2px 7px", borderRadius: "999px",
            background: "rgba(0,0,0,0.65)", color: "#fff",
            border: "1px solid rgba(255,255,255,0.25)",
          }}
        >
          {preview.imageUrls.length} images
        </span>
      )}
    </button>
  );
}

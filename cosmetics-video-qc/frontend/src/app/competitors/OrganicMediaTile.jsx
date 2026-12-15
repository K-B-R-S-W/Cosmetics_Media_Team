"use client";

import { useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Film, ImageOff, Images, Play } from "lucide-react";
import {
  isVideoMedia,
  mediaTypeLabel,
  photoCountLabel,
  postDurationLabel,
  postImageCandidates,
} from "@/lib/postMedia";

/**
 * P7 organic media tile (P9 STEP 3e).
 *
 * Reserved aspect ratio, a designed placeholder when the source has no usable image,
 * a play badge + duration for video/reel/short/stream, and left/right arrows plus
 * swipe/keyboard for a photo carousel. It never prints "Preview expired".
 *
 * P9: each WebPReel tries its candidates in order — the cached poster first, then the live
 * platform thumbnail — so a cache object deleted by the bucket lifecycle still shows the
 * reel. The placeholder appears only when NO candidate is usable.
 */
export default function OrganicMediaTile({ post, onOpen }) {
  const candidates = postImageCandidates(post);
  const primaries = candidates.filter((entry) => !entry.fallback);
  const fallbacks = candidates.filter((entry) => entry.fallback);
  const isVideo = isVideoMedia(post.mediaType);
  const [index, setIndex] = useState(0);
  // The candidate list position per image slot, so a broken cache URL falls through.
  const [failed, setFailed] = useState([]);
  const [touchStart, setTouchStart] = useState(null);
  const swipeRef = useRef(false);
  // A photo carousel has one candidate list; a reel lists cache first, live second, so a
  // failed cache URL still shows the live thumbnail. A dead cached FIRST photo also
  // falls back to the live CDN copy without becoming a second carousel slide.
  const slots = isVideo
    ? [candidates]
    : primaries.map((entry, slotIndex) => (slotIndex === 0 ? [entry, ...fallbacks] : [entry]));
  const usable = [];
  const usableSources = [];
  for (const slot of slots) {
    const candidate = slot.find((entry) => !failed.includes(entry.url));
    if (candidate) {
      usable.push(candidate.url);
      usableSources.push(candidate.source);
    }
  }
  const current = usable.length ? usable[index % usable.length] : null;
  // P9 STEP 3e test hook: "cache", "live", "media" or "placeholder".
  const currentIndex = current ? usable.indexOf(current) : -1;
  const sourceKind = currentIndex >= 0 ? (usableSources[currentIndex] || "live") : "placeholder";
  const countLabel = photoCountLabel(post);
  const duration = postDurationLabel(post);
  const label = mediaTypeLabel(post);

  const markFailed = (url) => {
    setFailed((previous) => {
      if (previous.includes(url)) return previous;
      const next = [...previous, url];
      // P9 STEP 3e: when a REEL's first candidate 404s (a deleted cache object), try the
      // live thumbnail next instead of dropping straight to the placeholder.
      // (The tile already lists every video candidate as "usable", so removing the broken
      // one is enough; a reel with no other candidate falls straight to the placeholder.)
      return next;
    });
    setIndex(0);
  };
  const go = (delta) => {
    if (usable.length < 2) return;
    setIndex((value) => (value + delta + usable.length) % usable.length);
  };
  const onKeyDown = (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onOpen();
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      go(-1);
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      go(1);
    }
  };
  const onTouchStart = (event) => {
    setTouchStart(event.touches?.[0]?.clientX ?? null);
  };
  const onTouchEnd = (event) => {
    if (touchStart === null) return;
    const end = event.changedTouches?.[0]?.clientX ?? touchStart;
    if (Math.abs(end - touchStart) > 36) {
      swipeRef.current = true;
      go(end < touchStart ? 1 : -1);
    }
    setTouchStart(null);
  };

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => {
        if (swipeRef.current) {
          swipeRef.current = false;
          return;
        }
        onOpen();
      }}
      onKeyDown={onKeyDown}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
      aria-label={`Open the details of this ${label.toLowerCase()} post`}
      data-testid="post-media"
      data-post-id={post.id}
      data-media-kind={post.mediaType || "unknown"}
      data-media-source={sourceKind}
      style={{
        position: "relative", width: "100%",
        aspectRatio: isVideo ? "16 / 10" : "4 / 3",
        borderRadius: "10px", overflow: "hidden", marginBottom: "12px",
        background: "rgba(0,0,0,0.4)", border: "1px solid var(--border-subtle)",
        cursor: "pointer", userSelect: "none",
      }}
    >
      {current ? (
        <img
          src={current}
          alt={isVideo ? "Video preview" : "Post image"}
          onError={() => markFailed(current)}
          style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
        />
      ) : (
        <div style={{
          width: "100%", height: "100%", display: "flex", flexDirection: "column",
          alignItems: "center", justifyContent: "center", gap: "8px", color: "var(--text-muted)",
          background: "linear-gradient(135deg, rgba(56,189,248,0.06), rgba(var(--accent-2-rgb),0.06))",
        }}>
          {isVideo ? <Film size={26} /> : (countLabel ? <Images size={26} /> : <ImageOff size={26} />)}
          <span style={{ fontSize: "11px", fontWeight: "600" }}>{label}</span>
        </div>
      )}

      {isVideo && current && (
        <span
          aria-hidden="true"
          style={{
            position: "absolute", inset: 0, display: "grid", placeItems: "center",
            background: "rgba(0,0,0,0.22)",
          }}
        >
          <span style={{
            width: "44px", height: "44px", borderRadius: "50%",
            background: "rgba(0,0,0,0.58)", border: "1px solid rgba(255,255,255,0.5)",
            display: "grid", placeItems: "center",
          }}>
            <Play size={18} color="#fff" fill="#fff" />
          </span>
        </span>
      )}

      {isVideo && duration && (
        <span style={{
          position: "absolute", bottom: "8px", left: "8px",
          fontSize: "10px", fontWeight: "800", padding: "2px 7px", borderRadius: "999px",
          background: "rgba(0,0,0,0.72)", color: "#fff", border: "1px solid rgba(255,255,255,0.25)",
        }}>
          {duration}
        </span>
      )}

      {countLabel && (
        <span style={{
          position: "absolute", top: "8px", right: "8px",
          fontSize: "10px", fontWeight: "800", padding: "2px 7px", borderRadius: "999px",
          background: "rgba(0,0,0,0.65)", color: "#fff", border: "1px solid rgba(255,255,255,0.25)",
        }}>
          {countLabel}
        </span>
      )}

      {!isVideo && usable.length > 1 && (
        <>
          <button
            type="button"
            aria-label="Previous image"
            onClick={(event) => { event.stopPropagation(); go(-1); }}
            style={{ ...arrowStyle, left: "8px" }}
          >
            <ChevronLeft size={14} />
          </button>
          <button
            type="button"
            aria-label="Next image"
            onClick={(event) => { event.stopPropagation(); go(1); }}
            style={{ ...arrowStyle, right: "8px" }}
          >
            <ChevronRight size={14} />
          </button>
          <span style={{
            position: "absolute", bottom: "8px", left: "50%", transform: "translateX(-50%)",
            fontSize: "10px", fontWeight: "700", padding: "2px 7px", borderRadius: "999px",
            background: "rgba(0,0,0,0.65)", color: "#fff",
          }}>
            {index + 1} / {usable.length}
          </span>
        </>
      )}
    </div>
  );
}

const arrowStyle = {
  position: "absolute", top: "50%", transform: "translateY(-50%)",
  width: "28px", height: "28px", borderRadius: "50%",
  background: "rgba(0,0,0,0.62)", border: "1px solid rgba(255,255,255,0.35)",
  color: "#fff", display: "grid", placeItems: "center", cursor: "pointer", zIndex: 1,
};

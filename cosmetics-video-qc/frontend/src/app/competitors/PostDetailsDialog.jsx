"use client";

import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, ExternalLink, X } from "lucide-react";
import {
  formatFullTimestamp,
  formatHashtags,
  formatPostDate,
} from "@/lib/competitorPosts";
import {
  isVideoMedia,
  mediaTypeLabel,
  platformLabel,
  postCategory,
  postDurationLabel,
  postImages,
  postOpenLabel,
  postStatTiles,
  engagementRateLabel,
  contentTypeLabel,
  isUnclassified,
} from "@/lib/postMedia";
import { Card, CopyButton, DIALOG_CSS, Hero, LinkRow, StatTile, pillStyle } from "./AdDialogParts";
import { useDialogBehaviour } from "./useDialogBehaviour";

/** The organic post Details dialog. Shares the ad popup's parts and behaviour. */
export default function PostDetailsDialog({ post, siblings = [], onClose, onNavigate }) {
  const { panelRef, onOverlayClick } = useDialogBehaviour(Boolean(post), onClose);
  const [imageIndex, setImageIndex] = useState(0);
  const [showAllText, setShowAllText] = useState(false);

  const preview = useMemo(() => {
    if (!post) return { kind: "none", posterUrl: null, imageUrls: [], videoUrls: [] };
    const images = postImages(post);
    const kind = isVideoMedia(post.mediaType)
      ? "video"
      : (images.length > 1 ? "carousel" : (images.length === 1 ? "image" : "none"));
    return {
      kind,
      posterUrl: images[0] || null,
      imageUrls: images,
      videoUrls: [],
    };
  }, [post]);

  if (!post) return null;
  const tiles = postStatTiles(post);
  const engagement = engagementRateLabel(post);
  const category = postCategory(post);
  const typeLabel = contentTypeLabel(post);
  const unclassified = isUnclassified(post);
  const mediaLabel = mediaTypeLabel(post);
  const caption = String(post.caption || "");
  const isLong = caption.length > 220;
  const hashtags = formatHashtags(post.hashtags);
  const index = siblings.findIndex((sibling) => sibling.id === post.id);
  const previous = index > 0 ? siblings[index - 1] : null;
  const next = index >= 0 && index < siblings.length - 1 ? siblings[index + 1] : null;
  const go = (delta) => {
    const target = delta < 0 ? previous : next;
    if (target && onNavigate) {
      setImageIndex(0);
      setShowAllText(false);
      onNavigate(target);
    }
  };

  if (typeof document === "undefined") return null;
  return createPortal(
    <div onClick={onOverlayClick} style={{ position: "fixed", inset: 0, zIndex: 200 }} className="ad-dialog-overlay">
      <style>{DIALOG_CSS}</style>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="post-details-title"
        tabIndex={-1}
        className="ad-dialog-panel"
      >
        <div className="ad-dialog-header" style={{
          padding: "14px 18px 12px", borderBottom: "1px solid var(--border-subtle)",
          background: "rgba(11,14,20,0.99)",
        }}>
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "12px" }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: "10px", fontWeight: "800", letterSpacing: "0.07em", color: "var(--text-muted)", textTransform: "uppercase" }}>
                {platformLabel(post.platform)} · {mediaLabel}
              </div>
              <h2 id="post-details-title" style={{ fontSize: "18px", fontWeight: "800", color: "#fff", marginTop: "3px" }}>
                {post.competitor}
              </h2>
              <div style={{ display: "flex", alignItems: "center", gap: "7px", marginTop: "6px", flexWrap: "wrap" }}>
                <span style={pillStyle}>{mediaLabel}</span>
                {typeLabel && (
                  <span
                    data-testid="post-content-type"
                    title={unclassified ? "Saved before classification: content_type is NULL" : undefined}
                    style={{
                      ...pillStyle,
                      color: unclassified ? "#fbbf24" : undefined,
                      borderColor: unclassified ? "rgba(245,158,11,0.35)" : undefined,
                    }}
                  >
                    {typeLabel}
                  </span>
                )}
                {category && <span style={pillStyle}>{category}</span>}
                <span title={formatFullTimestamp(post.date)} style={{ fontSize: "11px", fontWeight: "600", color: "var(--text-muted)" }}>
                  {formatPostDate(post.date)}
                </span>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close post details"
              style={{
                background: "rgba(255,255,255,0.05)", border: "1px solid var(--border-subtle)",
                borderRadius: "8px", color: "var(--text-secondary)", cursor: "pointer",
                display: "grid", placeItems: "center", width: "30px", height: "30px", flex: "0 0 auto",
              }}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="ad-dialog-body">
          <Hero
            preview={preview}
            videoUrl={isVideoMedia(post.mediaType) ? post.url : null}
            adLibraryUrl={post.url}
            imageIndex={imageIndex}
            onImageIndex={setImageIndex}
            fallbackLinkLabel={postOpenLabel(post)}
            failureText="Image unavailable"
            videoUnavailableText={mediaLabel}
            durationLabel={postDurationLabel(post)}
          />

          {tiles.length > 0 && (
            <div style={{
              display: "grid", gridTemplateColumns: `repeat(${Math.min(tiles.length, 5)}, minmax(0, 1fr))`,
              gap: "8px", marginBottom: "12px",
            }}>
              {tiles.map((tile) => (
                <StatTile key={tile.key} label={tile.label} value={tile.value} title={tile.title} />
              ))}
            </div>
          )}

          {/* P9 STEP 4: one plain line, only when views are known and above zero. */}
          {engagement && (
            <p data-testid="post-dialog-engagement" style={{ fontSize: "12px", fontWeight: "700", color: "#34d399", margin: "0 0 12px" }}>
              {engagement}
            </p>
          )}

          {caption && (
            <Card
              title="Caption"
              action={<CopyButton value={caption} label="Copy caption" />}
            >
              <p
                className={`ad-copy-text ${isLong && !showAllText ? "ad-copy-clamped" : ""}`}
                style={{ fontSize: "13px", color: "var(--text-secondary)", margin: 0, whiteSpace: "pre-wrap" }}
              >
                {caption}
              </p>
              {isLong && (
                <button
                  type="button"
                  onClick={() => setShowAllText((value) => !value)}
                  style={{
                    marginTop: "6px", padding: 0, background: "none", border: "none",
                    color: "#38bdf8", fontSize: "11px", fontWeight: "700", cursor: "pointer",
                  }}
                >
                  {showAllText ? "Show less" : "Show more"}
                </button>
              )}
            </Card>
          )}

          {hashtags && (
            <Card title="Hashtags">
              <p style={{ fontSize: "12px", color: "var(--accent-pink)", margin: 0, wordBreak: "break-word" }}>
                {hashtags}
              </p>
            </Card>
          )}

          {post.url && (
            <Card title="Open">
              <LinkRow label="Post" url={post.url} />
            </Card>
          )}
        </div>

        <div className="ad-dialog-footer" style={{ padding: "10px 16px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
          {post.url ? (
            <a
              href={post.url}
              target="_blank"
              rel="noreferrer"
              style={{
                display: "inline-flex", alignItems: "center", gap: "6px", padding: "8px 13px",
                borderRadius: "9px", background: "linear-gradient(135deg, #0284c7, #0369a1)",
                color: "#fff", fontSize: "12px", fontWeight: "700", textDecoration: "none",
              }}
            >
              {postOpenLabel(post)} <ExternalLink size={12} />
            </a>
          ) : <span />}
          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            <button
              type="button"
              onClick={() => go(-1)}
              disabled={!previous}
              aria-label="Previous post"
              style={navButtonStyle}
            >
              <ChevronLeft size={14} />
            </button>
            <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
              {index >= 0 ? `${index + 1} / ${siblings.length}` : "1 / 1"}
            </span>
            <button
              type="button"
              onClick={() => go(1)}
              disabled={!next}
              aria-label="Next post"
              style={navButtonStyle}
            >
              <ChevronRight size={14} />
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

const navButtonStyle = {
  background: "rgba(255,255,255,0.05)", border: "1px solid var(--border-subtle)",
  borderRadius: "7px", color: "var(--text-secondary)", cursor: "pointer",
  display: "grid", placeItems: "center", width: "28px", height: "28px",
};

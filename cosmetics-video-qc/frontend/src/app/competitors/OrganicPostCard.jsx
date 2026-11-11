"use client";

import { ExternalLink, Eye, Heart, MessageCircle } from "lucide-react";

import {
  engagementRateLabel,
  engagementRate as engagementRateValue,
  mediaTypeLabel,
  platformLabel,
  postCategory,
  postOpenLabel,
  contentTypeLabel,
  isUnclassified,
} from "@/lib/postMedia";
import { formatCount } from "@/lib/competitorPosts";
import OrganicMediaTile from "./OrganicMediaTile";

/**
 * P10 — the organic card, moved out of page.jsx so the footer rule is in one place.
 *
 * Two problems it fixes:
 *   * footers sat at different heights because the caption/hashtag block changed size;
 *     the caption now reserves 3 lines and the hashtag line 1 line, and the footer is
 *     pinned with `marginTop: auto`, so every footer in a row shares the same Y.
 *   * metrics, the engagement pill, Details and "Open on …" were crammed into one row;
 *     the footer is now two rows: stats on top, engagement + actions below. Both actions
 *     are 28px tall, never wrap, and the platform link shortens to "Open" before it wraps.
 *
 * Every existing test id, label and text is kept.
 */
export default function OrganicPostCard({ post, onOpen, tracked = false, onToggleTrack = null }) {
  const isIG = post.platform === "instagram";
  const isTT = post.platform === "tiktok";
  const isFB = post.platform === "facebook";
  const badgeColor = isIG ? "#e1306c" : (isTT ? "var(--accent-cyan)" : (isFB ? "#1877f2" : "#ff0000"));
  const badgeBg = isIG ? "rgba(225, 48, 108, 0.15)" : (isTT ? "rgba(0, 242, 234, 0.15)" : (isFB ? "rgba(24, 119, 242, 0.15)" : "rgba(255, 0, 0, 0.15))"));
  const viewsLabel = formatCount(post.views);
  const likesLabel = formatCount(post.likes);
  const commentsLabel = formatCount(post.comments);
  const hasMetrics = viewsLabel !== null || likesLabel !== null || commentsLabel !== null;
  // P13: a rate above 100% means the view count is unreliable, so it is not printed.
  const engagementRate = engagementRateValue(post);
  const engagementUnreliable = engagementRate !== null && engagementRate > 100;
  const engagementLabel = engagementUnreliable
    ? "Engagement n/a (views unreliable)"
    : engagementRateLabel(post);
  const openLabel = postOpenLabel(post);
  const platformName = platformLabel(post.platform);
  const typeLabel = contentTypeLabel(post);
  const unclassified = isUnclassified(post);

  return (
    <div
      className="glass-panel competitor-card"
      data-testid="organic-card"
      data-organic-post-id={String(post.id ?? "")}
      data-post-date={post.date || ""}
      style={{
        padding: "20px", height: "100%", display: "flex", flexDirection: "column",
        transition: "transform 0.2s ease, border-color 0.2s ease",
      }}
    >
      <OrganicMediaTile post={post} onOpen={onOpen} />
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
          <span style={{
            fontSize: "10px", fontWeight: "800", textTransform: "uppercase",
            padding: "4px 8px", borderRadius: "6px",
            background: badgeBg, color: badgeColor, border: `1px solid ${badgeColor}40`
          }}>
            {platformName}
          </span>
          <span
            data-testid="post-media-type"
            style={{
              fontSize: "10px", fontWeight: "700", padding: "4px 7px", borderRadius: "6px",
              background: "rgba(255,255,255,0.04)", color: "var(--text-secondary)",
              border: "1px solid var(--border-subtle)",
            }}
          >
            {mediaTypeLabel(post)}
          </span>
          {post.isOwn && (
            <span data-testid="own-brand-chip" style={{ fontSize: "10px", fontWeight: "800", padding: "4px 7px", borderRadius: "6px", background: "rgba(244,63,94,0.14)", color: "#fda4af", border: "1px solid rgba(244,63,94,0.35)" }}>Our brand</span>
          )}
          {typeLabel && (
            <span
              data-testid="post-content-type"
              title={unclassified ? "Saved before classification: content_type is NULL" : undefined}
              style={{
                fontSize: "10px", fontWeight: "700", padding: "4px 7px", borderRadius: "6px",
                background: unclassified ? "rgba(245,158,11,0.10)" : "rgba(255,255,255,0.04)",
                color: unclassified ? "#fbbf24" : "var(--text-secondary)",
                border: `1px solid ${unclassified ? "rgba(245,158,11,0.35)" : "var(--border-subtle)"}`,
              }}
            >
              {typeLabel}
            </span>
          )}
          {postCategory(post) && (
            <span
              data-testid="post-category"
              style={{
                fontSize: "10px", fontWeight: "700", padding: "4px 7px", borderRadius: "6px",
                background: "rgba(56,189,248,0.08)", color: "#7dd3fc",
                border: "1px solid rgba(56,189,248,0.22)",
              }}
            >
              {postCategory(post)}
            </span>
          )}
        </div>
        <span title={post.dateTitle} style={{ fontSize: "11px", color: "var(--text-muted)", whiteSpace: "nowrap" }}>{post.dateLabel}</span>
      </div>

      <h4 style={{ fontSize: "15px", fontWeight: "700", color: "#fff", marginBottom: "8px" }}>
        {post.competitor}
      </h4>

      {/* Reserve 3 caption lines + 1 hashtag line, so the block above the footer matches. */}
      <p
        data-testid="post-caption"
        style={{
          fontSize: "13px", color: "var(--text-secondary)", lineHeight: "19.5px", height: "58.5px",
          display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical", overflow: "hidden",
          marginBottom: "8px",
        }}
      >
        {post.caption || "No caption provided"}
      </p>

      <p
        data-testid="post-hashtags"
        style={{
          fontSize: "11px", lineHeight: "16px", height: "16px", marginBottom: "10px",
          color: post.hashtagsLabel ? "var(--accent-pink)" : "transparent",
          whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
        }}
      >
        {post.hashtagsLabel || "\u00a0"}
      </p>

      <div style={{ marginTop: "auto" }}>
        <div
          style={{
            display: "flex", flexDirection: "column", gap: "8px",
            paddingTop: "12px", borderTop: "1px solid var(--border-subtle)",
            fontSize: "12px", color: "var(--text-secondary)",
          }}
        >
          {/* Row 1: the public counts. */}
          <div data-testid="post-footer-stats" style={{ display: "flex", gap: "10px", alignItems: "center", flexWrap: "wrap", minWidth: 0 }}>
            {viewsLabel !== null && (
              <span data-testid="post-views" style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                <Eye size={13} color="var(--text-muted)" />
                {viewsLabel}
              </span>
            )}
            {likesLabel !== null && (
              <span data-testid="post-likes" style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                <Heart size={13} color="#f43f5e" />
                {likesLabel}
              </span>
            )}
            {commentsLabel !== null && (
              <span data-testid="post-comments" style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                <MessageCircle size={13} color="var(--accent-cyan)" />
                {commentsLabel}
              </span>
            )}
            {!hasMetrics && (
              <span data-testid="post-no-metrics" style={{ color: "var(--text-muted)", fontSize: "11px" }}>
                No public metrics
              </span>
            )}
          </div>

          {/* P12 row 2: the engagement pill alone on its line, so it can never truncate. */}
          {engagementLabel && (
            <div style={{ display: "flex", minWidth: 0 }}>
              <span
                data-testid="post-engagement"
                title={engagementUnreliable
                  ? "(likes + comments + shares) / views. Instagram does not report shares, so its rate is a little lower. Above 100% means the view count is unreliable."
                  : "(likes + comments + shares) / views. Instagram does not report shares, so its rate is a little lower."}
                style={{
                  display: "inline-block", flexShrink: 0, whiteSpace: "nowrap",
                  maxWidth: "none", overflow: "visible", textOverflow: "clip",
                  color: "#34d399", fontWeight: "700", fontSize: "11px",
                  padding: "2px 8px", borderRadius: "999px",
                  background: "rgba(52,211,153,0.10)", border: "1px solid rgba(52,211,153,0.3)",
                }}
              >
                {engagementLabel}
              </span>
            </div>
          )}

          {/* P12 row 3: both actions share a two-column grid, same 32px height, no wrap. */}
          {/* P13: "Track growth" is optional, so the grid adapts to two or three actions. */}
          <div style={{ display: "grid", gridTemplateColumns: onToggleTrack ? "minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1fr)" : "minmax(0, 1fr) minmax(0, 1fr)", gap: "8px" }}>
            {onToggleTrack && (
              <button
                type="button"
                onClick={onToggleTrack}
                aria-pressed={tracked}
                data-testid="post-track-growth"
                title={tracked ? "Stop tracking this post's growth" : "Track this post's growth"}
                style={{
                  height: "32px", padding: "0 8px", borderRadius: "6px", cursor: "pointer",
                  display: "flex", alignItems: "center", justifyContent: "center",
                  background: tracked ? "rgba(34,211,238,0.14)" : "rgba(255,255,255,0.05)",
                  border: `1px solid ${tracked ? "rgba(34,211,238,0.45)" : "var(--border-subtle)"}`,
                  color: tracked ? "#a5f3fc" : "var(--text-secondary)", fontSize: "11px", fontWeight: "700",
                  whiteSpace: "nowrap", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis",
                }}
              >
                {tracked ? "Tracking" : "Track growth"}
              </button>
            )}
            <button
              type="button"
              onClick={onOpen}
              data-testid="post-details-button"
              style={{
                height: "32px", padding: "0 8px", borderRadius: "6px", cursor: "pointer",
                display: "flex", alignItems: "center", justifyContent: "center",
                background: "rgba(255,255,255,0.05)", border: "1px solid var(--border-subtle)",
                color: "var(--text-secondary)", fontSize: "11px", fontWeight: "700",
                whiteSpace: "nowrap", minWidth: 0, overflow: "hidden",
              }}
            >
              Details
            </button>
            {post.url && post.url !== "#" ? (
              <a
                href={post.url}
                target="_blank"
                rel="noreferrer"
                data-testid="post-open-link"
                className="post-open-link"
                title={openLabel}
                style={{
                  height: "32px", padding: "0 8px", borderRadius: "6px",
                  border: "1px solid rgba(244,63,94,0.35)", background: "rgba(244,63,94,0.08)",
                  color: "var(--accent-pink)", display: "flex", alignItems: "center", justifyContent: "center", gap: "4px",
                  textDecoration: "none", fontSize: "11px", fontWeight: "700",
                  whiteSpace: "nowrap", minWidth: 0, overflow: "hidden",
                }}
              >
                {/* P12: the full label while it fits, otherwise just "Open" (title keeps the rest). */}
                <span className="post-open-full">{openLabel}</span>
                <span className="post-open-short">Open</span>
                <ExternalLink size={12} style={{ flexShrink: 0 }} />
              </a>
            ) : (
              <span aria-hidden="true" />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

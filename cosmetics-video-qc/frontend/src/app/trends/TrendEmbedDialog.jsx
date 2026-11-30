"use client";

import { ExternalLink, X } from "lucide-react";

import { useTrendsDialog } from "./useTrendsDialog";
import { TR } from "./theme";
import { avatarHue, formatCount, formatShareRate, initialsFor } from "@/lib/trends/format.js";
import { ReachChip } from "./TrendCard";

/** The TikTok embed URL for a video id. No other host is ever framed. */
export function embedUrl(videoId) {
  return `https://www.tiktok.com/embed/v2/${encodeURIComponent(videoId)}`;
}

/**
 * The Latest Trends popup: the TikTok embed plus the reel's numbers.
 *
 * This is the browse view only — nothing is stored and nothing is written. The
 * Shortlist popup plays our saved copy instead (see TrendPlayer).
 */
export default function TrendEmbedDialog({ item, onClose }) {
  const { panelRef, onOverlayClick } = useTrendsDialog(true, onClose);
  return (
    <div className={TR.modalOverlay} role="presentation" onClick={onOverlayClick}>
      <div
        ref={panelRef}
        className={TR.modalPanel}
        role="dialog"
        aria-modal="true"
        aria-label={item.caption || "Trend reel"}
        tabIndex={-1}
      >
        <button type="button" className={TR.modalClose} onClick={onClose} aria-label="Close">
          <X size={18} />
        </button>
        <div className={TR.modalFrame}>
          <iframe
            src={embedUrl(item.video_id)}
            title={item.caption || "TikTok reel"}
            allow="autoplay; encrypted-media; picture-in-picture"
            allowFullScreen
            data-testid="trends-embed"
          />
        </div>
        <div className={TR.modalSide}>
          <p className={TR.caption} data-lines={6}>{item.caption || "No caption"}</p>
          <div className={TR.creatorRow}>
            <span
              className={TR.avatar}
              style={{ background: `hsl(${avatarHue(item.creator_name)} 60% 32%)` }}
              aria-hidden="true"
            >
              {initialsFor(item.creator_name)}
            </span>
            <span className={TR.creatorName}>{item.creator_name || "Unknown creator"}</span>
          </div>
          <div className={TR.chipRow}>
            <ReachChip value={item.outlier} />
            <span className={TR.chip}>{formatCount(item.views)} views</span>
            <span className={TR.chip}>{formatCount(item.likes)} likes</span>
            {formatShareRate(item.share_rate) ? (
              <span className={TR.chip}>{formatShareRate(item.share_rate)} share rate</span>
            ) : null}
          </div>
          {item.link ? (
            <a className={TR.ghostButton} href={item.link} target="_blank" rel="noreferrer noopener">
              <ExternalLink size={14} /> Open on TikTok
            </a>
          ) : null}
          <p className={TR.subtitle}>
            If the player is blocked, use Open on TikTok.
          </p>
        </div>
      </div>
    </div>
  );
}

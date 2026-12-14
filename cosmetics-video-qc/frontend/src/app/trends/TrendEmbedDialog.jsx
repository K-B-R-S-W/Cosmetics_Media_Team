"use client";

import { useState } from "react";
import { Check, Download, ExternalLink, EyeOff, Loader2, X } from "lucide-react";

import { useTrendsDialog } from "./useTrendsDialog";
import { TR } from "./theme";
import {
  avatarHue,
  decodeUnicodeEscapes,
  formatCount,
  formatShareRate,
  initialsFor,
} from "@/lib/trends/format.js";
import { ReachChip } from "./TrendCard";
import PlatformBadge from "./PlatformBadge";
import { PLATFORM_LABELS } from "@/lib/trends/constants.js";
import { platformOf } from "@/lib/trends/list.js";
import { EMBED_STAGE_MAX_WIDTH, embedIframeStyle } from "./embedLayout";

/** The TikTok embed URL for a video id. No other host is ever framed. */
export function embedUrl(videoId) {
  return `https://www.tiktok.com/embed/v2/${encodeURIComponent(videoId)}`;
}

/** The YouTube embed for a namespaced id ("youtube:<id>"). No other host is framed. */
/** The Instagram reel embed for "instagram:<shortCode>". */
export function instagramEmbedUrl(videoId) {
  const code = String(videoId || "").replace(/^instagram:/, "");
  return `https://www.instagram.com/reel/${encodeURIComponent(code)}/embed`;
}

/** Facebook's public video plugin for a reel link. Only facebook.com links are used. */
export function facebookEmbedUrl(link) {
  const href = String(link || "");
  if (!/^https:\/\/(www\.)?facebook\.com\//.test(href)) return "";
  return `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(href)}&show_text=false&t=0`;
}

export function youtubeEmbedUrl(videoId) {
  const raw = String(videoId || "").replace(/^youtube:/, "");
  return `https://www.youtube.com/embed/${encodeURIComponent(raw)}?rel=0&playsinline=1`;
}

/**
 * The Latest Trends popup: the TikTok embed, the reel's numbers, and the two
 * decisions the team makes while watching.
 *
 * This is the browse view. It writes nothing itself: `onShortlist` and `onHide` are
 * the page's own handlers, the very same functions the grid card runs, so the popup
 * can never drift from the card's behaviour. The Shortlist popup plays our saved copy
 * instead (see TrendPlayer) and is unchanged.
 *
 * The embed paints a white page around its player inside a cross-origin iframe, so
 * the fix is a clip: `.tr-embed-stage` is sized to the video's measured rectangle
 * and the iframe is scaled and offset so the white falls outside `overflow: hidden`.
 * The numbers live in ./embedLayout.js with the measurement that produced them.
 */
export default function TrendEmbedDialog({
  item,
  onClose,
  onShortlist,
  onHide,
  busy = false,
  workerEnabled = true,
  workerOffMessage = "Trends saving is not switched on in this deployment yet.",
}) {
  const { panelRef, onOverlayClick } = useTrendsDialog(true, onClose);
  // A failure keeps the popup open and leaves the buttons as they were, so the same
  // click can simply be retried.
  const [actionError, setActionError] = useState(null);
  const [pending, setPending] = useState(null);

  const status = String(item.status || "new");
  const shortlisted = status === "shortlisted";
  const savingDownload = String(item.video_status || "none") === "saving";
  const disabled = busy || pending !== null;
  // Rows stored before the ingest fix carry literal \uXXXX escapes; decoding here is
  // what fixes them without a backfill.
  const caption = decodeUnicodeEscapes(item.caption);
  const creator = decodeUnicodeEscapes(item.creator_name);
  const platform = platformOf(item);
  const platformLabel = PLATFORM_LABELS[platform] || "the original platform";

  const ACTIONS = { shortlist: onShortlist, hide: onHide };

  async function run(action, fn) {
    setActionError(null);
    setPending(action);
    try {
      await fn(item);
    } catch (err) {
      // Remember WHICH action failed, so Retry repeats that one rather than guessing
      // from the message text.
      setActionError({ action, message: err.message || "Could not update the reel" });
    } finally {
      setPending(null);
    }
  }

  return (
    <div className={TR.modalOverlay} role="presentation" onClick={onOverlayClick}>
      <div
        ref={panelRef}
        className={`${TR.modalPanel} tr-modal-panel-embed`}
        role="dialog"
        aria-modal="true"
        aria-label={caption || "Trend reel"}
        tabIndex={-1}
      >
        <button type="button" className={TR.modalClose} onClick={onClose} aria-label="Close">
          <X size={18} />
        </button>
        <div
          className="tr-embed-stage"
          style={{ maxWidth: `${EMBED_STAGE_MAX_WIDTH}px` }}
          data-testid="trends-embed-stage"
        >
          {platform !== "tiktok" ? (
            // YouTube, Instagram and Facebook players are already a clean stage: no
            // clipping, just fill it.
            <iframe
              className="tr-embed-iframe tr-embed-iframe-plain"
              src={
                platform === "youtube"
                  ? youtubeEmbedUrl(item.video_id)
                  : platform === "instagram"
                    ? instagramEmbedUrl(item.video_id)
                    : facebookEmbedUrl(item.link)
              }
              title={caption || `${platformLabel} reel`}
              allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
              allowFullScreen
              data-testid="trends-embed"
            />
          ) : (
            <iframe
              className="tr-embed-iframe"
              src={embedUrl(item.video_id)}
              title={caption || "TikTok reel"}
              allow="autoplay; encrypted-media; picture-in-picture"
              allowFullScreen
              scrolling="no"
              style={embedIframeStyle()}
              data-testid="trends-embed"
            />
          )}
        </div>
        <div className={`${TR.modalSide} tr-modal-details`}>
          <p className={TR.caption} data-lines={6}>{caption || "No caption"}</p>
          <div className={TR.creatorRow}>
            <span
              className={TR.avatar}
              style={{ background: `hsl(${avatarHue(creator)} 60% 32%)` }}
              aria-hidden="true"
            >
              {initialsFor(creator)}
            </span>
            <span className={TR.creatorName}>{creator || "Unknown creator"}</span>
            {/* In the creator row, not its own row: a new row pushed the action
                buttons below the fold at 390 px. */}
            <span style={{ marginLeft: "auto", flex: "0 0 auto" }}>
              <PlatformBadge platform={platform} />
            </span>
          </div>
          <div className={TR.chipRow}>
            <ReachChip value={item.outlier} />
            {Number(item.views) > 0 ? (
              <span className={TR.chip}>{formatCount(item.views)} views</span>
            ) : (
              <span className={TR.chip} data-testid="popup-views-unknown">Views not shown</span>
            )}
            <span className={TR.chip}>{formatCount(item.likes)} likes</span>
            {platform === "tiktok" && formatShareRate(item.share_rate) ? (
              <span className={TR.chip}>{formatShareRate(item.share_rate)} share rate</span>
            ) : null}
          </div>

          {/* The same two decisions as the card, under the chips and above the link. */}
          <div className={TR.popupActions}>
            <button
              type="button"
              className={`${TR.smallButton} ${shortlisted ? "" : "tr-btn-primary"}`}
              onClick={() => run("shortlist", onShortlist)}
              disabled={disabled || shortlisted || !workerEnabled}
              title={workerEnabled ? undefined : workerOffMessage}
              data-testid="trends-popup-shortlist"
            >
              {pending === "shortlist" ? (
                <Loader2 size={13} className="animate-spin" />
              ) : shortlisted ? (
                <Check size={13} />
              ) : (
                <Download size={13} />
              )}
              {shortlisted ? "Shortlisted" : "Shortlist"}
            </button>
            <button
              type="button"
              className={TR.smallButton}
              onClick={() => run("hide", onHide)}
              disabled={disabled}
              data-testid="trends-popup-hide"
            >
              {pending === "hide" ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <EyeOff size={13} />
              )}
              Not relevant
            </button>
          </div>

          {savingDownload ? (
            <span className={TR.savingLine} data-testid="trends-popup-saving">
              <Loader2 size={12} className="animate-spin" /> Saving video...
            </span>
          ) : null}

          {actionError ? (
            <span
              className="tr-inline-error"
              role="alert"
              data-testid="trends-popup-error"
            >
              {actionError.message}{" "}
              <button
                type="button"
                className={TR.undoButton}
                onClick={() => run(actionError.action, ACTIONS[actionError.action])}
                data-testid="trends-popup-retry"
              >
                Retry
              </button>
            </span>
          ) : null}

          {item.link ? (
            // A2/A4: a real button, full width under the chips and above the helper
            // sentence. It is an anchor styled as `.tr-btn`, so `a.tr-btn` in
            // globals.css removes the default underline in every state, not only
            // inside `.tr-actions`.
            <a
              className="tr-btn tr-btn-tiktok"
              href={item.link}
              target="_blank"
              rel="noreferrer noopener"
              data-testid="trends-popup-open-tiktok"
            >
              <ExternalLink size={14} />{" "}
              {platform === "tiktok" ? "Open on TikTok" : `Open on ${platformLabel}`}
            </a>
          ) : null}
          <p className={TR.subtitle}>
            If the player is blocked, use{" "}
            {platform === "tiktok" ? "Open on TikTok" : `Open on ${platformLabel}`}.
          </p>
        </div>
      </div>
    </div>
  );
}

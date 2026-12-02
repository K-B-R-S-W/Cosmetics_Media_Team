"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  Check,
  Clock,
  Download,
  ExternalLink,
  EyeOff,
  Loader2,
  MinusCircle,
  X,
} from "lucide-react";

import TrendCover from "./TrendCover";
import { ReachChip } from "./TrendCard";
import { useTrendsDialog } from "./useTrendsDialog";
import { TR } from "./theme";
import {
  avatarHue,
  decodeUnicodeEscapes,
  formatCount,
  formatShareRate,
  initialsFor,
} from "@/lib/trends/format.js";

/**
 * The Shortlist popup: our saved copy, not the TikTok embed.
 *
 * Playback must not wait on bookkeeping, so the presign comes first and the
 * expiry reset (which the route fires without awaiting) lands afterwards. The
 * three states are all explicit:
 *   - saved   -> <video controls autoplay playsinline> on the presigned URL;
 *   - failed  -> a calm line with Re-download and Open on TikTok;
 *   - expired -> the cover with "Video expired" and the same two actions.
 *
 * A5: it is now at PARITY with the live popup. It carries the same chip row (Reach,
 * views, likes, share rate - each only when the item has the number), the same
 * Shortlist / Not relevant decisions under the chips, and the same full-width
 * "Open on TikTok" button directly below them. The old `margin-top: auto` pin put
 * that link at the bottom of the column, leaving an empty gap in the middle.
 *
 * Esc, the overlay click, Tab trapping and focus restoration all come from
 * useTrendsDialog, which the page already uses for the scan confirm.
 */
export default function TrendPlayer({
  item,
  workerEnabled,
  onClose,
  onRetry,
  onExpired,
  onShortlist,
  onUnshortlist,
  onHide,
  busy = false,
}) {
  const { panelRef, onOverlayClick } = useTrendsDialog(true, onClose);
  const [state, setState] = useState({ phase: "loading", url: null, message: null });
  const [actionError, setActionError] = useState(null);
  const [pending, setPending] = useState(null);

  const status = String(item.video_status || "none");
  // Rows stored before the ingest fix carry literal \uXXXX escapes.
  const caption = decodeUnicodeEscapes(item.caption);
  const creator = decodeUnicodeEscapes(item.creator_name);
  const shortlisted = String(item.status || "") === "shortlisted";
  const disabled = busy || pending !== null;

  const load = useCallback(async () => {
    setState({ phase: "loading", url: null, message: null });
    try {
      const response = await fetch("/api/trends/play", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoId: item.video_id }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        // A 409 means the object is gone: reflect "expired" in the grid behind us.
        if (body.videoStatus === "expired" && typeof onExpired === "function") onExpired(item);
        setState({
          phase: body.videoStatus === "expired" ? "expired" : "error",
          url: null,
          message: body.error || "Could not play the saved video",
        });
        return;
      }
      setState({ phase: "playing", url: body.url, message: null });
    } catch (error) {
      setState({ phase: "error", url: null, message: error.message || "Could not play the saved video" });
    }
  }, [item, onExpired]);

  useEffect(() => {
    if (status === "saved") load();
    else if (status === "expired") setState({ phase: "expired", url: null, message: null });
    else setState({ phase: "unavailable", url: null, message: null });
  }, [status, load]);

  async function run(action, fn) {
    if (typeof fn !== "function") return;
    setActionError(null);
    setPending(action);
    try {
      await fn(item);
    } catch (err) {
      // The failure keeps the popup open so the same click can simply be retried.
      setActionError({ action, message: err.message || "Could not update the reel" });
    } finally {
      setPending(null);
    }
  }

  const showVideo = state.phase === "playing" && state.url;
  const isExpired = state.phase === "expired" || status === "expired";
  const shareRate = formatShareRate(item.share_rate);
  // Retry repeats the SAME action that failed, tracked explicitly rather than
  // guessed from the message text.
  const ACTIONS = { shortlist: onShortlist, unshortlist: onUnshortlist, hide: onHide };

  return (
    <div className={TR.modalOverlay} role="presentation" onClick={onOverlayClick}>
      <div
        ref={panelRef}
        className={`${TR.modalPanel} tr-modal-panel-embed tr-modal-panel-video`}
        role="dialog"
        aria-modal="true"
        aria-label={caption || "Saved reel"}
        tabIndex={-1}
      >
        <button type="button" className={TR.modalClose} onClick={onClose} aria-label="Close">
          <X size={18} />
        </button>

        <div className={`${TR.modalFrame} tr-modal-frame-video`}>
          {showVideo ? (
            <video
              className={TR.popupPlayer}
              src={state.url}
              controls
              autoPlay
              playsInline
              data-testid="trends-video"
              onError={() => setState({
                phase: "error",
                url: null,
                message: "The saved copy could not be played",
              })}
            />
          ) : isExpired ? (
            <div className="tr-popup-fallback" data-testid="trends-video-expired">
              <TrendCover
                url={item.cover_url}
                className="tr-popup-cover"
                testId={`trend-cover-popup-${item.video_id}`}
              />
              <p className="tr-popup-fallback-text">
                <Clock size={14} /> Video expired
              </p>
            </div>
          ) : state.phase === "loading" ? (
            <div className="tr-popup-fallback" data-testid="trends-video-loading">
              <Loader2 size={20} className="animate-spin" aria-hidden="true" />
              <p className="tr-popup-fallback-text">Preparing the saved video...</p>
            </div>
          ) : (
            <div className="tr-popup-fallback" data-testid="trends-video-error">
              <TrendCover
                url={item.cover_url}
                className="tr-popup-cover"
                testId={`trend-cover-popup-${item.video_id}`}
              />
              <p className="tr-popup-fallback-text">
                <AlertCircle size={14} /> {state.message || "This video is not saved"}
              </p>
            </div>
          )}
        </div>

        <div className={`${TR.modalSide} tr-modal-details`}>
          <p className={TR.caption} data-lines={6} title={caption || ""}>
            {caption || "No caption"}
          </p>
          <div className={TR.creatorRow}>
            <span
              className={TR.avatar}
              style={{ background: `hsl(${avatarHue(creator)} 60% 32%)` }}
              aria-hidden="true"
            >
              {initialsFor(creator)}
            </span>
            <span className={TR.creatorName}>{creator || "Unknown creator"}</span>
          </div>

          {/* The same chips as the live popup. Reach and share rate appear only when
              the item actually has the number. */}
          <div className={TR.chipRow}>
            <ReachChip value={item.outlier} />
            <span className={TR.chip}>{formatCount(item.views)} views</span>
            <span className={TR.chip}>{formatCount(item.likes)} likes</span>
            {shareRate ? <span className={TR.chip}>{shareRate} share rate</span> : null}
          </div>

          {/* A5: the same two decisions as the live popup, same place. */}
          <div className={TR.popupActions}>
            {shortlisted && typeof onUnshortlist === "function" ? (
              <button
                type="button"
                className={TR.smallButton}
                onClick={() => run("unshortlist", onUnshortlist)}
                disabled={disabled}
                data-testid="trends-player-unshortlist"
              >
                {pending === "unshortlist" ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <MinusCircle size={13} />
                )}
                Un-shortlist
              </button>
            ) : (
              <button
                type="button"
                className={`${TR.smallButton} ${shortlisted ? "" : "tr-btn-primary"}`}
                onClick={() => run("shortlist", onShortlist)}
                disabled={disabled || shortlisted || !workerEnabled || typeof onShortlist !== "function"}
                title={workerEnabled ? undefined : "Trends saving is not switched on in this deployment yet."}
                data-testid="trends-player-shortlist"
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
            )}
            <button
              type="button"
              className={TR.smallButton}
              onClick={() => run("hide", onHide)}
              disabled={disabled || typeof onHide !== "function"}
              data-testid="trends-player-hide"
            >
              {pending === "hide" ? (
                <Loader2 size={13} className="animate-spin" />
              ) : (
                <EyeOff size={13} />
              )}
              Not relevant
            </button>
          </div>

          {isExpired || state.phase === "error" ? (
            <button
              type="button"
              className={`${TR.smallButton} tr-player-retry`}
              onClick={onRetry}
              disabled={!workerEnabled}
              title={workerEnabled ? undefined : "Trends saving is not switched on in this deployment yet."}
              data-testid="trends-popup-retry"
            >
              <Download size={13} /> Re-download
            </button>
          ) : null}

          {state.phase === "unavailable" && status !== "expired" ? (
            <span className={TR.savingLine} data-testid="trends-player-saving">
              <Loader2 size={12} className="animate-spin" /> Saving video...
            </span>
          ) : null}

          {actionError ? (
            <span className="tr-inline-error" role="alert" data-testid="trends-player-error">
              {actionError.message}{" "}
              <button
                type="button"
                className={TR.undoButton}
                onClick={() => run(actionError.action, ACTIONS[actionError.action])}
                data-testid="trends-player-retry-action"
              >
                Retry
              </button>
            </span>
          ) : null}

          {item.link ? (
            // A5: the same enhanced full-width button as the live popup, directly
            // under the chips. No margin-top:auto pin, so no empty gap above it.
            <a
              className="tr-btn tr-btn-tiktok"
              href={item.link}
              target="_blank"
              rel="noreferrer noopener"
              data-testid="trends-player-open-tiktok"
            >
              <ExternalLink size={14} /> Open on TikTok
            </a>
          ) : null}

          {isExpired ? (
            <p className={TR.subtitle}>
              The saved copy was removed after its 30-day window. Re-downloading starts a new one.
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

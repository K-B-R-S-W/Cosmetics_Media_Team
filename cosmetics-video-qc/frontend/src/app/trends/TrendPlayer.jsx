"use client";

import { useCallback, useEffect, useState } from "react";
import { AlertCircle, Clock, Download, ExternalLink, Loader2, X } from "lucide-react";

import TrendCover from "./TrendCover";
import { useTrendsDialog } from "./useTrendsDialog";
import { TR } from "./theme";
import { avatarHue, formatCount, initialsFor } from "@/lib/trends/format.js";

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
 * Esc, the overlay click, Tab trapping and focus restoration all come from
 * useTrendsDialog, which the page already uses for the scan confirm.
 */
export default function TrendPlayer({ item, workerEnabled, onClose, onRetry, onExpired }) {
  const { panelRef, onOverlayClick } = useTrendsDialog(true, onClose);
  const [state, setState] = useState({ phase: "loading", url: null, message: null });

  const status = String(item.video_status || "none");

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

  const showVideo = state.phase === "playing" && state.url;
  const isExpired = state.phase === "expired" || status === "expired";

  return (
    <div className={TR.modalOverlay} role="presentation" onClick={onOverlayClick}>
      <div
        ref={panelRef}
        className={`${TR.modalPanel} tr-modal-panel-embed tr-modal-panel-video`}
        role="dialog"
        aria-modal="true"
        aria-label={item.caption || "Saved reel"}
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

        <div className={TR.modalSide}>
          <p className={TR.caption} data-lines={6} title={item.caption || ""}>
            {item.caption || "No caption"}
          </p>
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
            <span className={TR.chip}>{formatCount(item.views)} views</span>
            <span className={TR.chip}>{formatCount(item.likes)} likes</span>
          </div>

          <div className="tr-actions">
            {item.link ? (
              <a className={TR.smallButton} href={item.link} target="_blank" rel="noreferrer noopener">
                <ExternalLink size={13} /> Open on TikTok
              </a>
            ) : null}
            {isExpired || state.phase === "error" ? (
              <button
                type="button"
                className={TR.smallButton}
                onClick={onRetry}
                disabled={!workerEnabled}
                title={workerEnabled ? undefined : "Trends saving is not switched on in this deployment yet."}
                data-testid="trends-popup-retry"
              >
                <Download size={13} /> Re-download
              </button>
            ) : null}
          </div>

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

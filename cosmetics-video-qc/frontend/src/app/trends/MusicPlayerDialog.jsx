"use client";

import { useState } from "react";
import { Bookmark, Check, ExternalLink, Loader2, X } from "lucide-react";

import { useTrendsDialog } from "./useTrendsDialog";
import { TR } from "./theme";
import { CopyNameButton } from "./MusicCard";
import { formatCount } from "@/lib/trends/format.js";
import { isShortlistedSong, musicEmbedUrl, songLabel } from "@/lib/trends/music.js";

/**
 * The song popup: YouTube's own embedded player (landscape, so no TikTok-style clip),
 * the clean name, and the same Shortlist and Copy actions as the card. View-only: the
 * player is the whole experience; nothing is downloaded or extracted.
 */
export default function MusicPlayerDialog({ row, onClose, onShortlist, busy = false }) {
  const { panelRef, onOverlayClick } = useTrendsDialog(true, onClose);
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState(null);
  const shortlisted = isShortlistedSong(row);
  const src = musicEmbedUrl(row.video_id);

  async function toggle() {
    setActionError(null);
    setPending(true);
    try {
      await onShortlist(row);
    } catch (err) {
      setActionError(err.message || "Could not update the Shortlist");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className={TR.modalOverlay} role="presentation" onClick={onOverlayClick}>
      <div
        ref={panelRef}
        className={`${TR.modalPanel} tr-music-dialog`}
        role="dialog"
        aria-modal="true"
        aria-label={songLabel(row) || "Song"}
        tabIndex={-1}
      >
        <button type="button" className={TR.modalClose} onClick={onClose} aria-label="Close">
          <X size={18} />
        </button>
        <div className="tr-music-stage">
          {src ? (
            <iframe
              className="tr-music-iframe"
              src={src}
              title={songLabel(row) || "Song"}
              allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
              allowFullScreen
              data-testid="music-embed"
            />
          ) : null}
        </div>
        <div className="tr-music-dialog-side">
          <p className="tr-music-name" data-testid="music-dialog-name">{songLabel(row) || "Untitled"}</p>
          <p className="tr-music-raw">{row.title_raw}</p>
          <div className={TR.chipRow}>
            {row.channel ? <span className={TR.chip}>{row.channel}</span> : null}
            {row.view_count ? <span className={TR.chip}>{formatCount(row.view_count)} views</span> : null}
          </div>
          <div className={TR.popupActions}>
            <button
              type="button"
              className={`${TR.smallButton} ${shortlisted ? "" : "tr-btn-primary"}`}
              onClick={toggle}
              disabled={busy || pending || shortlisted || !onShortlist}
              data-testid="music-popup-shortlist"
            >
              {pending ? <Loader2 size={13} className="animate-spin" /> : shortlisted ? <Check size={13} /> : <Bookmark size={13} />}
              {shortlisted ? "Shortlisted" : "Shortlist"}
            </button>
            <CopyNameButton row={row} testId="music-popup-copy" />
          </div>
          {actionError ? (
            <span className="tr-inline-error" role="alert" data-testid="music-popup-error">{actionError}</span>
          ) : null}
          {row.link ? (
            <a className="tr-btn tr-btn-tiktok" href={row.link} target="_blank" rel="noreferrer noopener">
              <ExternalLink size={14} /> Open on YouTube
            </a>
          ) : null}
        </div>
      </div>
    </div>
  );
}

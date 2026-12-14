"use client";

import { useEffect, useState } from "react";
import { Bookmark, Check, ExternalLink, Loader2, X } from "lucide-react";

import { useTrendsDialog } from "./useTrendsDialog";
import { TR } from "./theme";
import { CopyNameButton } from "./MusicCard";
import { embedUrl, instagramEmbedUrl } from "./TrendEmbedDialog";
import { EMBED_STAGE_MAX_WIDTH, embedIframeStyle } from "./embedLayout";
import { formatCount } from "@/lib/trends/format.js";
import { MUSIC_MAX_CLIP_SEC, MUSIC_SOUND_TYPES, PLATFORM_LABELS } from "@/lib/trends/constants.js";
import {
  clipText,
  formatClock,
  hasClip,
  isReelOnly,
  isShortlistedSong,
  musicEmbedUrl,
  parseClock,
  songLabel,
  validateClip,
} from "@/lib/trends/music.js";

/** The reel that uses a sound, in TikTok's or Instagram's own player. Nothing is fetched by us. */
function ReelStage({ row }) {
  const instagram = row.reel_platform === "instagram";
  const label = songLabel(row) || "Reel";
  return (
    <div className="tr-embed-stage" style={{ maxWidth: `${EMBED_STAGE_MAX_WIDTH}px` }} data-testid="music-reel-stage">
      {instagram ? (
        <iframe
          className="tr-embed-iframe tr-embed-iframe-plain"
          src={instagramEmbedUrl(row.reel_video_id)}
          title={`Reel using ${label}`}
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          allowFullScreen
          data-testid="music-reel-embed"
        />
      ) : (
        <iframe
          className="tr-embed-iframe"
          src={embedUrl(row.reel_video_id)}
          title={`Reel using ${label}`}
          allow="autoplay; encrypted-media; picture-in-picture"
          allowFullScreen
          scrolling="no"
          style={embedIframeStyle()}
          data-testid="music-reel-embed"
        />
      )}
    </div>
  );
}

/** Start / End inputs (mm:ss) plus Save and Clear. Only for songs that play on YouTube. */
function ClipEditor({ row, onSave, busy }) {
  const [start, setStart] = useState(hasClip(row) ? formatClock(row.clip_start_sec) : "");
  const [end, setEnd] = useState(hasClip(row) ? formatClock(row.clip_end_sec) : "");
  const [error, setError] = useState(null);
  const [saved, setSaved] = useState(false);

  async function save(clear = false) {
    setError(null);
    setSaved(false);
    const startSec = clear ? null : start.trim() === "" ? null : parseClock(start);
    const endSec = clear ? null : end.trim() === "" ? null : parseClock(end);
    if (!clear && ((start.trim() !== "" && startSec === null) || (end.trim() !== "" && endSec === null))) {
      setError("Use times like 1:05.");
      return;
    }
    const clip = validateClip(startSec, endSec);
    if (!clip.ok) {
      setError(clip.error);
      return;
    }
    try {
      await onSave({ startSec: clip.startSec, endSec: clip.endSec });
      if (clear) {
        setStart("");
        setEnd("");
      }
      setSaved(true);
    } catch (err) {
      setError(err.message || "Could not save the clip");
    }
  }

  return (
    <div className="tr-music-clip" data-testid="music-clip-editor">
      <span className={TR.filterLabel}>CLIP (max {MUSIC_MAX_CLIP_SEC} s)</span>
      <div className="tr-music-clip-fields">
        <label className="tr-music-clip-field">
          <span>Start</span>
          <input
            type="text"
            inputMode="numeric"
            placeholder="1:05"
            value={start}
            onChange={(event) => setStart(event.target.value)}
            data-testid="music-clip-start"
          />
        </label>
        <label className="tr-music-clip-field">
          <span>End</span>
          <input
            type="text"
            inputMode="numeric"
            placeholder="1:25"
            value={end}
            onChange={(event) => setEnd(event.target.value)}
            data-testid="music-clip-end"
          />
        </label>
        <button type="button" className={TR.smallButton} onClick={() => save(false)} disabled={busy} data-testid="music-clip-save">
          Save clip
        </button>
        {hasClip(row) ? (
          <button type="button" className={TR.smallButton} onClick={() => save(true)} disabled={busy} data-testid="music-clip-clear">
            Clear
          </button>
        ) : null}
      </div>
      {error ? <span className="tr-inline-error" role="alert" data-testid="music-clip-error">{error}</span> : null}
      {saved && !error ? <span className="tr-music-saved" data-testid="music-clip-saved">Saved. The player now plays only this part.</span> : null}
    </div>
  );
}

/**
 * The sound popup. A song that plays on YouTube gets YouTube's own player, with the saved
 * clip (start and end) and the clip editor. A sound with no YouTube video (an original
 * sound, or a song we could not match) plays as the reel that uses it, in TikTok's or
 * Instagram's own embed. The team can tag a sound Background / Start / End and shortlist
 * it. View-only: nothing is downloaded or extracted.
 */
export default function MusicPlayerDialog({ row, onClose, onShortlist, onSaveSettings, busy = false }) {
  const { panelRef, onOverlayClick } = useTrendsDialog(true, onClose);
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState(null);
  const [view, setView] = useState("song"); // "song" (YouTube) or "reel" (a reel using it)
  const shortlisted = isShortlistedSong(row);
  const reelOnly = isReelOnly(row);
  const hasReelToShow = Boolean(row.reel_video_id);
  const showReel = reelOnly || (view === "reel" && hasReelToShow);
  const src = reelOnly ? null : musicEmbedUrl(row.video_id, row);
  const platform = PLATFORM_LABELS[row.reel_platform] || "reel";

  useEffect(() => {
    setActionError(null);
    setView("song");
  }, [row.video_id]);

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

  async function setType(id) {
    setActionError(null);
    try {
      await onSaveSettings?.(row, { soundType: row.sound_type === id ? null : id });
    } catch (err) {
      setActionError(err.message || "Could not save the type");
    }
  }

  return (
    <div className={TR.modalOverlay} role="presentation" onClick={onOverlayClick}>
      <div
        ref={panelRef}
        className={`${TR.modalPanel} tr-music-dialog${showReel ? " tr-music-dialog-reel" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={songLabel(row) || "Song"}
        tabIndex={-1}
      >
        <button type="button" className={TR.modalClose} onClick={onClose} aria-label="Close">
          <X size={18} />
        </button>
        {showReel ? (
          <ReelStage row={row} />
        ) : (
          <div className="tr-music-stage">
            {src ? (
              <iframe
                key={src}
                className="tr-music-iframe"
                src={src}
                title={songLabel(row) || "Song"}
                allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
                allowFullScreen
                data-testid="music-embed"
              />
            ) : null}
          </div>
        )}
        <div className="tr-music-dialog-side">
          <p className="tr-music-name" data-testid="music-dialog-name">{songLabel(row) || "Untitled"}</p>
          {reelOnly ? (
            <p className="tr-music-raw" data-testid="music-reel-note">
              {row.sound_original ? "An original sound" : "A song"} used in this {platform} reel. Play the reel to hear it.
            </p>
          ) : (
            <p className="tr-music-raw">{row.title_raw}</p>
          )}
          <div className={TR.chipRow}>
            {row.channel ? <span className={TR.chip}>{row.channel}</span> : null}
            {row.reel_views ? <span className={TR.chip}>{formatCount(row.reel_views)} views on {platform}</span> : null}
            {!reelOnly && row.view_count ? <span className={TR.chip}>{formatCount(row.view_count)} views</span> : null}
            {hasClip(row) ? <span className={TR.chip} data-testid="music-dialog-clip">{clipText(row)}</span> : null}
          </div>

          {!reelOnly && hasReelToShow ? (
            <div className="tr-music-type" data-testid="music-view-picker">
              <span className={TR.filterLabel}>WATCH</span>
              <div className="tr-segmented" role="group" aria-label="What to play">
                <button type="button" aria-pressed={view === "song"} onClick={() => setView("song")} data-testid="music-view-song">
                  The song
                </button>
                <button type="button" aria-pressed={view === "reel"} onClick={() => setView("reel")} data-testid="music-view-reel">
                  The {platform} reel using it
                </button>
              </div>
            </div>
          ) : null}

          <div className="tr-music-type" data-testid="music-type-picker">
            <span className={TR.filterLabel}>USE AS</span>
            <div className="tr-segmented" role="group" aria-label="Sound type">
              {MUSIC_SOUND_TYPES.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  aria-pressed={row.sound_type === entry.id}
                  onClick={() => setType(entry.id)}
                  disabled={busy}
                  data-testid={`music-type-${entry.id}`}
                >
                  {entry.label}
                </button>
              ))}
            </div>
          </div>

          {!reelOnly ? (
            <ClipEditor key={row.video_id} row={row} busy={busy} onSave={(clip) => onSaveSettings(row, clip)} />
          ) : null}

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
          {row.sound_link ? (
            <a className="tr-btn tr-btn-tiktok" href={row.sound_link} target="_blank" rel="noreferrer noopener">
              <ExternalLink size={14} /> Open the sound on TikTok
            </a>
          ) : row.link ? (
            <a className="tr-btn tr-btn-tiktok" href={row.link} target="_blank" rel="noreferrer noopener">
              <ExternalLink size={14} /> {reelOnly ? `Open the ${platform} reel` : "Open on YouTube"}
            </a>
          ) : null}
        </div>
      </div>
    </div>
  );
}

"use client";

import { useState } from "react";
import { Bookmark, Check, Copy, ExternalLink, Loader2, Music2, Play } from "lucide-react";

import { TR } from "./theme";
import TrendCover from "./TrendCover";
import { formatCount } from "@/lib/trends/format.js";
import {
  clipText,
  hasReel,
  isReelOnly,
  isShortlistedSong,
  rankIn,
  reelViews,
  songLabel,
  soundTypeLabel,
} from "@/lib/trends/music.js";
import { MUSIC_REGIONS, PLATFORM_LABELS } from "@/lib/trends/constants.js";

/** Put text on the clipboard. Returns whether it worked; never throws. */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.opacity = "0";
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(area);
      return ok;
    } catch {
      return false;
    }
  }
}

/** The Copy button: puts "Song - Artist" on the clipboard and says so for 2 seconds. */
export function CopyNameButton({ row, testId = "music-copy" }) {
  const [state, setState] = useState("idle");
  async function onCopy() {
    const ok = await copyText(songLabel(row));
    setState(ok ? "copied" : "failed");
    setTimeout(() => setState("idle"), 2000);
  }
  return (
    <button type="button" className={TR.smallButton} onClick={onCopy} data-testid={testId}>
      {state === "copied" ? <Check size={13} /> : <Copy size={13} />}
      {state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : "Copy name"}
    </button>
  );
}

/** What the second line of a row says about where the sound comes from. */
export function sourceLine(row) {
  if (isReelOnly(row) || row.sound_original) {
    const platform = PLATFORM_LABELS[row.reel_platform] || "reel";
    return row.sound_original ? `Original sound on ${platform}` : `Sound on ${platform}`;
  }
  return row.title_raw;
}

/**
 * One sound as a slim row: a small cover (opens the player), the clean "Song - Artist",
 * where it comes from, chips (rank, reel views, clip, type) and the actions. View-only:
 * there is no download anywhere on this row.
 */
export default function MusicCard({
  row,
  region,
  busy = false,
  onPlay,
  onShortlist,
  onRemove,
  mode = "latest",
}) {
  const shortlisted = isShortlistedSong(row);
  const rank = rankIn(row, region);
  const regionLabel = MUSIC_REGIONS.find((entry) => entry.id === region)?.label;
  const reel = hasReel(row);
  const clip = clipText(row);
  const type = soundTypeLabel(row.sound_type);
  const platform = PLATFORM_LABELS[row.reel_platform] || "reel";
  return (
    <article className="tr-music-row" role="listitem" data-testid={`music-card-${row.video_id}`}>
      <button
        type="button"
        className="tr-music-thumb"
        onClick={() => onPlay?.(row)}
        aria-label={`Play ${songLabel(row)}`}
        data-testid={`music-play-${row.video_id}`}
      >
        {row.thumbnail_url ? (
          <TrendCover url={row.thumbnail_url} alt="" className="tr-music-thumb-img" testId="music-cover" />
        ) : (
          <span className="tr-music-thumb-blank" aria-hidden="true"><Music2 size={20} /></span>
        )}
        <span className="tr-music-thumb-play" aria-hidden="true"><Play size={16} /></span>
      </button>
      <div className="tr-music-text">
        <p className="tr-music-name" title={songLabel(row)}>{songLabel(row) || "Untitled"}</p>
        <p className="tr-music-raw" title={sourceLine(row)}>{sourceLine(row)}</p>
        <div className="tr-music-chips">
          {rank !== null ? (
            <span className={TR.chipStrong} data-testid="music-rank">#{rank} {regionLabel}</span>
          ) : null}
          {reel && reelViews(row) > 0 ? (
            <span className="tr-chip tr-chip-category" data-testid="music-reels">
              {formatCount(reelViews(row))} views on {platform}
            </span>
          ) : null}
          {!reel && row.view_count ? <span className={TR.chip}>{formatCount(row.view_count)} views</span> : null}
          {type ? <span className={TR.chip} data-testid="music-type">{type}</span> : null}
          {clip ? <span className={TR.chip} data-testid="music-clip">{clip}</span> : null}
        </div>
      </div>
      <div className="tr-music-actions">
        {mode === "shortlist" ? (
          <button
            type="button"
            className={TR.smallButton}
            onClick={() => onRemove?.(row)}
            disabled={busy}
            data-testid="music-unshortlist"
          >
            {busy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} Remove
          </button>
        ) : shortlisted ? (
          <button type="button" className={TR.smallButton} disabled data-testid="music-shortlisted">
            <Check size={13} /> Shortlisted
          </button>
        ) : (
          <button
            type="button"
            className={TR.smallButton}
            onClick={() => onShortlist?.(row)}
            disabled={busy}
            data-testid="music-shortlist"
          >
            {busy ? <Loader2 size={13} className="animate-spin" /> : <Bookmark size={13} />} Shortlist
          </button>
        )}
        <CopyNameButton row={row} />
        {row.link ? (
          <a
            className={TR.smallButton}
            href={row.sound_link || row.link}
            target="_blank"
            rel="noreferrer noopener"
            aria-label={row.sound_link ? "Open the sound on TikTok" : isReelOnly(row) ? "Open the reel" : "Open on YouTube"}
          >
            <ExternalLink size={13} /> {row.sound_link ? "TikTok" : isReelOnly(row) ? "Reel" : "YouTube"}
          </a>
        ) : null}
      </div>
    </article>
  );
}

export function MusicEmptyIcon() {
  return <Music2 size={20} aria-hidden="true" />;
}

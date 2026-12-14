"use client";

import { useState } from "react";
import { Bookmark, Check, Copy, ExternalLink, Loader2, Music2, Play } from "lucide-react";

import { TR } from "./theme";
import TrendCover from "./TrendCover";
import { formatCount } from "@/lib/trends/format.js";
import { isShortlistedSong, rankIn, reelCount, songLabel } from "@/lib/trends/music.js";
import { MUSIC_REGIONS } from "@/lib/trends/constants.js";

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

/**
 * One song: thumbnail (opens the player), clean "Song - Artist", the raw YouTube title
 * under it so the team can judge the match, chips, and the actions. View-only: there is
 * no download anywhere on this card.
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
  const reels = reelCount(row);
  const regionLabel = MUSIC_REGIONS.find((entry) => entry.id === region)?.label;
  return (
    <article className={`${TR.card} tr-music-card`} role="listitem" data-testid={`music-card-${row.video_id}`}>
      <button
        type="button"
        className={`${TR.coverWrap} tr-music-cover`}
        onClick={() => onPlay?.(row)}
        aria-label={`Play ${songLabel(row)}`}
        data-testid={`music-play-${row.video_id}`}
      >
        <TrendCover url={row.thumbnail_url} alt="" className={TR.cover} testId="music-cover" />
        <span className="tr-play tr-music-play" aria-hidden="true"><Play size={22} /></span>
      </button>
      <div className="tr-music-text">
        <p className="tr-music-name" title={songLabel(row)}>{songLabel(row) || "Untitled"}</p>
        <p className="tr-music-raw" title={row.title_raw}>{row.title_raw}</p>
      </div>
      <div className={TR.chipRow}>
        {rank !== null ? (
          <span className={TR.chipStrong} data-testid="music-rank">#{rank} {regionLabel}</span>
        ) : null}
        {reels > 0 ? (
          <span className="tr-chip tr-chip-category" data-testid="music-reels">
            Used in {reels} {reels === 1 ? "reel" : "reels"}
          </span>
        ) : null}
        {row.view_count ? <span className={TR.chip}>{formatCount(row.view_count)} views</span> : null}
      </div>
      <div className="tr-actions">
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
          <a className={TR.smallButton} href={row.link} target="_blank" rel="noreferrer noopener">
            <ExternalLink size={13} /> YouTube
          </a>
        ) : null}
      </div>
    </article>
  );
}

export function MusicEmptyIcon() {
  return <Music2 size={20} aria-hidden="true" />;
}

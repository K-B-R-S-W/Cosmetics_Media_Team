"use client";

import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  Clock,
  Download,
  ExternalLink,
  Loader2,
  MinusCircle,
  Play,
} from "lucide-react";

import TrendCard from "./TrendCard";
import { TR } from "./theme";
import { FORMAT_TAGS, PLATFORM_LABELS, VIDEO_STATUS } from "@/lib/trends/constants.js";
import { platformOf } from "@/lib/trends/list.js";
import { normalizeNote, videoStatusDetail } from "@/lib/trends/format.js";

const STATUS_ICONS = {
  check: Check,
  alert: AlertCircle,
  clock: Clock,
  loader: Loader2,
  download: Download,
};

/**
 * One shortlisted reel, as the same card Latest Trends uses.
 *
 * Under the cover: a two-line caption, the status chip, the adaptation note and
 * the format select. Every video status renders through this one component, so a
 * saving, failed or expired card keeps the same size as a saved one and the grid
 * never leaves a blank box.
 *
 * The note autosaves on blur and shows a small "Saved" for a moment.
 */
export default function ShortlistCard({
  item,
  busy,
  workerEnabled,
  categories = [],
  onOpen,
  onPlay,
  onPatch,
  onRetry,
  onUnshortlist,
}) {
  const [note, setNote] = useState(item.note || "");
  const [savedNote, setSavedNote] = useState(false);
  const savedTimer = useRef(null);
  const detail = videoStatusDetail(item);
  const StatusIcon = STATUS_ICONS[detail.icon] || Clock;
  const status = String(item.video_status || VIDEO_STATUS.NONE);
  const platform = platformOf(item);
  const platformLabel = PLATFORM_LABELS[platform] || "the original platform";
  const openLabel = platform === "tiktok" ? "Open on TikTok" : `Open on ${platformLabel}`;

  useEffect(() => {
    setNote(item.note || "");
  }, [item.note]);

  useEffect(() => () => {
    if (savedTimer.current) clearTimeout(savedTimer.current);
  }, []);

  function saveNote() {
    const normalised = normalizeNote(note);
    if (normalised === normalizeNote(item.note || "")) return;
    onPatch({ note: normalised });
    setSavedNote(true);
    if (savedTimer.current) clearTimeout(savedTimer.current);
    savedTimer.current = setTimeout(() => setSavedNote(false), 1800);
  }

  const statusChip = (
    <span
      className={TR.badge}
      data-tone={detail.tone}
      title={detail.title || undefined}
      data-testid="shortlist-video-status"
    >
      <StatusIcon size={12} className={detail.icon === "loader" ? "animate-spin" : undefined} />
      {detail.label}
    </span>
  );

  return (
    <TrendCard
      item={item}
      categories={categories}
      captionLines={2}
      onOpenCover={onOpen}
      testId={`shortlist-${item.video_id}`}
      coverOverlay={(
        <span className="tr-play" aria-hidden="true">
          <Play size={22} fill="#fff" />
        </span>
      )}
    >
      <div className={TR.chipRow}>
        {statusChip}
      </div>

      <label className="tr-note-label">
        <span>How we&apos;d adapt it</span>
        <input
          className={TR.input}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          onBlur={saveNote}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
          placeholder="e.g. our own counter, two clients, one punchline"
          maxLength={280}
          data-testid="shortlist-note"
        />
        {savedNote ? (
          <span className={TR.noteSave} role="status" data-testid="shortlist-note-saved">
            <Check size={11} /> Saved
          </span>
        ) : null}
      </label>

      <div className="tr-shortlist-tags">
        <select
          className={TR.select}
          value={item.format_tag || ""}
          onChange={(event) => onPatch({ formatTag: event.target.value || null })}
          aria-label="Format tag"
          data-testid="shortlist-format"
        >
          <option value="">No format</option>
          {FORMAT_TAGS.map((tag) => (
            <option key={tag.id} value={tag.id}>{tag.label}</option>
          ))}
        </select>
      </div>

      <div className="tr-actions">
        {status === VIDEO_STATUS.SAVED ? (
          <button
            type="button"
            className={`${TR.smallButton} tr-btn-primary`}
            onClick={onPlay}
            disabled={busy}
            data-testid="shortlist-play"
          >
            <Play size={13} /> Play saved
          </button>
        ) : null}

        {status === VIDEO_STATUS.EMBED ? (
          <button
            type="button"
            className={`${TR.smallButton} tr-btn-primary`}
            onClick={onOpen}
            disabled={busy}
            data-testid="shortlist-watch"
          >
            <Play size={13} /> Watch
          </button>
        ) : null}

        {status === VIDEO_STATUS.EXPIRED || status === VIDEO_STATUS.FAILED ? (
          <button
            type="button"
            className={TR.smallButton}
            onClick={onRetry}
            disabled={busy || !workerEnabled}
            title={workerEnabled ? undefined : "Trends saving is not switched on in this deployment yet."}
            data-testid="trends-retry-button"
          >
            <Download size={13} /> Re-download
          </button>
        ) : null}

        {item.link ? (
          <a
            className={TR.smallButton}
            href={item.link}
            target="_blank"
            rel="noreferrer noopener"
            data-testid="shortlist-open-tiktok"
          >
            <ExternalLink size={13} /> {openLabel}
          </a>
        ) : null}

        <button
          type="button"
          className={TR.smallButton}
          onClick={onUnshortlist}
          disabled={busy}
          data-testid="shortlist-unshortlist"
        >
          <MinusCircle size={13} /> Un-shortlist
        </button>
      </div>
    </TrendCard>
  );
}

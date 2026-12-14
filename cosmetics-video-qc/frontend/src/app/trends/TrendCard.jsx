"use client";

import { Heart, Play } from "lucide-react";

import PlatformBadge from "./PlatformBadge";
import TrendCover from "./TrendCover";
import { TR } from "./theme";
import { platformOf } from "@/lib/trends/list.js";
import {
  REACH_TITLE,
  avatarHue,
  categoryLabel,
  decodeUnicodeEscapes,
  formatCount,
  formatReach,
  formatShareRate,
  formatVelocity,
  initialsFor,
  postedAgo,
  reachTone,
} from "@/lib/trends/format.js";

/** The Reach chip. Never rendered for a missing or zero multiple. */
export function ReachChip({ value }) {
  const label = formatReach(value);
  if (!label) return null;
  const tone = reachTone(value);
  const className = tone === "strong"
    ? TR.chipStrong
    : tone === "muted"
      ? TR.chipMuted
      : TR.chip;
  return (
    <span className={className} title={REACH_TITLE} data-testid="trend-reach-chip">
      Reach {label}
    </span>
  );
}

/**
 * The TikTok-style grid card, shared by Latest Trends and the Shortlist.
 *
 * One component for both tabs is what keeps a single shortlisted item from
 * stretching into a full-width row: the Shortlist is the same auto-fill grid, so
 * one item is one normal-width card. `children` is the Shortlist-only block
 * (status, note, actions) and sits under the shared identity block.
 */
export default function TrendCard({
  item,
  onOpenCover,
  coverOverlay = null,
  actions = null,
  children = null,
  captionLines = 1,
  categories = [],
  testId,
}) {
  // Rows stored before the ingest fix carry literal \uXXXX escapes; decoding at
  // render time fixes them without a backfill. Every place this text appears --
  // the visible line, the title and the aria-label -- uses the same value.
  const caption = decodeUnicodeEscapes(item.caption);
  const creator = decodeUnicodeEscapes(item.creator_name);
  const platform = platformOf(item);
  const velocity = formatVelocity(item.velocity_views);
  return (
    <article className={TR.card} role="listitem" data-testid={testId}>
      <button
        type="button"
        className={TR.coverWrap}
        onClick={onOpenCover}
        aria-label={`Open ${caption || "this reel"}`}
        data-testid={`trend-card-${item.video_id}`}
      >
        <TrendCover
          url={item.cover_url}
          className={TR.cover}
          testId={`trend-cover-${item.video_id}`}
          overlay={(
            <>
              <PlatformBadge platform={platform} overlay />
              <span className={TR.likes}>
                <Heart size={12} /> {formatCount(item.likes)}
              </span>
              {coverOverlay || (
                <span className="tr-play" aria-hidden="true"><Play size={20} fill="#fff" /></span>
              )}
            </>
          )}
        />
      </button>

      <p
        className={TR.caption}
        data-lines={captionLines}
        title={caption || ""}
      >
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
        <span className={TR.posted}>{postedAgo(item.posted_at)}</span>
      </div>

      <div className={TR.chipRow}>
        <ReachChip value={item.outlier} />
        {platform === "tiktok" && formatShareRate(item.share_rate) ? (
          <span className={TR.chip}>{formatShareRate(item.share_rate)} share rate</span>
        ) : null}
        {Number(item.views) > 0 ? (
          <span className={TR.chip}>{formatCount(item.views)} views</span>
        ) : (
          // Facebook never gives a view count (and Instagram sometimes hides it): say
          // so instead of printing "0 views".
          <span className={TR.chip} data-testid="trend-views-unknown" title="This platform does not show a view count for this reel">
            Views not shown
          </span>
        )}
      </div>

      {item.category || velocity ? (
        <div className={TR.chipRow}>
          {item.category ? (
            <span className={`${TR.chip} tr-chip-category`} data-testid="trend-category-chip">
              {categoryLabel(item.category, categories)}
            </span>
          ) : null}
          {velocity ? (
            <span className={`${TR.chip} tr-chip-rising`} data-testid="trend-velocity-chip">
              {velocity}
            </span>
          ) : null}
        </div>
      ) : null}

      {children}

      {actions ? <div className="tr-actions">{actions}</div> : null}
    </article>
  );
}

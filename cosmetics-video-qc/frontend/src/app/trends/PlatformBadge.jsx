"use client";

import { PLATFORM_LABELS } from "@/lib/trends/constants.js";
import { platformOf } from "@/lib/trends/list.js";

/**
 * Where a reel came from. Shown on every Latest card and every Shortlist card, so
 * the team can tell a TikTok reel from a YouTube one at a glance. The label is
 * always text; the colour dot is only a hint, never the only signal.
 */
export default function PlatformBadge({ item, platform, overlay = false }) {
  const id = platform || platformOf(item);
  return (
    <span
      className={overlay ? "tr-platform-badge tr-platform-badge-overlay" : "tr-platform-badge"}
      data-platform={id}
      data-testid="trend-platform-badge"
    >
      <span className="tr-platform-dot" aria-hidden="true" />
      {PLATFORM_LABELS[id] || id}
    </span>
  );
}

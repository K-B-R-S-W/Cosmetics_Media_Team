/**
 * Trends presentation helpers: number formatting, the tone map, and the
 * deterministic initials used by the creator circle.
 *
 * Pure functions only, so the grid and the tests share one implementation.
 */

/** 586779 -> "586.8K", 1200000 -> "1.2M". Small numbers keep their digits. */
export function formatCount(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return "0";
  if (number < 1000) return String(Math.round(number));
  if (number < 1_000_000) {
    // One decimal, but only while it fits three significant digits: 586779 keeps
    // its tenth (586.8K), while 587999 rounds to 588K rather than a bogus 588.0K.
    return `${(number / 1000).toFixed(1).replace(/\.0$/, "")}K`;
  }
  if (number < 1_000_000_000) {
    return `${(number / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  }
  return `${(number / 1_000_000_000).toFixed(1).replace(/\.0$/, "")}B`;
}

/** The outlier multiple as the card's chip, e.g. "59.7x". */
export function formatOutlier(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return null;
  return `${number >= 100 ? number.toFixed(0) : number.toFixed(1)}x`;
}

/** Share rate as a percentage, e.g. 0.034 -> "3.4%". */
export function formatShareRate(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return null;
  const pct = number * 100;
  // Zero has no meaningful fraction; everything else keeps one decimal under 10%.
  if (pct === 0) return "0%";
  return `${pct >= 10 ? pct.toFixed(0) : pct.toFixed(1)}%`;
}

/**
 * Two initials for the avatar circle. Uses the display name, never an id, and
 * falls back to "?" rather than rendering an empty circle.
 */
export function initialsFor(name) {
  const text = String(name || "").trim();
  if (!text) return "?";
  const cleaned = text.replace(/^@/, "");
  const words = cleaned.split(/[\s._-]+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) {
    const single = words[0];
    return (single.slice(0, 2) || "?").toUpperCase();
  }
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}

/** A stable hue per creator so the same person keeps the same circle colour. */
export function avatarHue(name) {
  const text = String(name || "");
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) % 360;
  }
  return hash;
}

/** "3d ago" from an ISO timestamp; "—" when it is missing or unparseable. */
export function postedAgo(iso, now = Date.now()) {
  if (!iso) return "—";
  const when = Date.parse(iso);
  if (!Number.isFinite(when)) return "—";
  const diff = Math.max(0, now - when);
  const hours = Math.floor(diff / 3_600_000);
  if (hours < 1) return "just now";
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  return `${months}mo ago`;
}

/**
 * The tone map for the video status. Colour is never the only signal: every
 * tone ships an icon name and a text label alongside it.
 */
export const VIDEO_STATUS_TONES = {
  none: { tone: "neutral", label: "Not saved", icon: "download" },
  saving: { tone: "info", label: "Saving video...", icon: "loader" },
  saved: { tone: "pass", label: "Video saved", icon: "check" },
  failed: { tone: "fail", label: "Save failed", icon: "alert" },
  expired: { tone: "warn", label: "Video expired", icon: "clock" },
};

export function videoStatusTone(status) {
  return VIDEO_STATUS_TONES[String(status || "none")] || VIDEO_STATUS_TONES.none;
}

/** The shortlist note is free text; keep it to one line and a sane length. */
export const NOTE_MAX_LENGTH = 280;

export function normalizeNote(value) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, NOTE_MAX_LENGTH);
}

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

/**
 * Reach = views / creator followers, as the card's chip: 4694 -> "4,694×".
 *
 * The stored column is still `outlier`; only the label changed, because "0.1x
 * outlier" read as nonsense — a sub-1 multiple is a big account with ordinary
 * reach, not an outlier. Whole numbers get thousands separators, values under
 * 10 keep one decimal, and nothing is shown when the value is missing or zero.
 */
export function formatReach(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return null;
  const rounded = number < 10 ? Math.round(number * 10) / 10 : Math.round(number);
  const [whole, fraction] = String(rounded).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return fraction ? `${grouped}.${fraction}×` : `${grouped}×`;
}

/**
 * How the Reach chip is styled: accent from 10x, normal from 1x to 10x, muted
 * below 1x. Never red — a low multiple is ordinary reach, not a failure.
 */
export function reachTone(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return "none";
  if (number >= 10) return "strong";
  if (number >= 1) return "normal";
  return "muted";
}

/**
 * Some TikTok captions arrive with the escape SEQUENCE as literal text:
 *
 *   "\ud83d\udd25 QUALITY YOU CAN FEEL"  ->  "🔥 QUALITY YOU CAN FEEL"
 *
 * The backend decoder (backend/trends/normalise.py) fixes new rows; this one fixes
 * rows ALREADY STORED, so no database backfill is needed. Both sides share the same
 * test fixtures and must agree exactly.
 *
 * The rule is deliberately narrow:
 *   * only a well-formed 4-hex-digit escape is decoded;
 *   * a high+low surrogate pair becomes ONE character;
 *   * a lone surrogate, `\n`, `\u12` and every other backslash are left untouched;
 *   * an ESCAPED backslash (`\\`) is emitted as-is and never starts an escape, so
 *     `\\u0041` stays `\\u0041` instead of silently becoming `\A`;
 *   * it never throws: any non-string is coerced through String().
 */
export function decodeUnicodeEscapes(value) {
  if (value === null || value === undefined) return "";
  const text = String(value);
  if (!text.includes("\\u") && !text.includes("\\\\")) return text;

  const ESCAPE = /^\\u([0-9a-fA-F]{4})/;
  let out = "";
  let index = 0;
  while (index < text.length) {
    if (text[index] === "\\" && text.startsWith("\\\\", index)) {
      // An escaped backslash: emit both and keep going.
      out += "\\\\";
      index += 2;
      continue;
    }
    const match = ESCAPE.exec(text.slice(index, index + 6));
    if (!match) {
      out += text[index];
      index += 1;
      continue;
    }
    const code = parseInt(match[1], 16);
    const nextIndex = index + 6;
    if (code >= 0xd800 && code <= 0xdbff) {
      // A high surrogate is only meaningful with its low surrogate directly after.
      const low = ESCAPE.exec(text.slice(nextIndex, nextIndex + 6));
      if (low) {
        const lowCode = parseInt(low[1], 16);
        if (lowCode >= 0xdc00 && lowCode <= 0xdfff) {
          out += String.fromCodePoint(0x10000 + ((code - 0xd800) << 10) + (lowCode - 0xdc00));
          index = nextIndex + 6;
          continue;
        }
      }
      out += match[0];
      index = nextIndex;
      continue;
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      // A low surrogate with no high before it: not a pair, keep the text.
      out += match[0];
      index = nextIndex;
      continue;
    }
    out += String.fromCharCode(code);
    index = nextIndex;
  }
  return out;
}

/**
 * The full explanation behind the Reach chip.
 */
export const REACH_TITLE =
  "Views divided by the creator's followers. Above 1× means this reel reached more people than the creator has followers.";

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
  failed: { tone: "fail", label: "Video failed", icon: "alert" },
  expired: { tone: "warn", label: "Video expired", icon: "clock" },
  // YouTube reels play from their own embed: nothing to download or to expire.
  embed: { tone: "info", label: "Plays on its platform", icon: "check" },
  // A Facebook save that could not download: the card links out to the original reel.
  link: { tone: "warn", label: "Open on Facebook to watch", icon: "alert" },
};

export function videoStatusTone(status) {
  return VIDEO_STATUS_TONES[String(status || "none")] || VIDEO_STATUS_TONES.none;
}

/** DD/MM/YYYY, the date format used by the shortlist expiry labels. */
export function formatDay(iso) {
  const when = Date.parse(String(iso || ""));
  if (!Number.isFinite(when)) return null;
  const date = new Date(when);
  const day = String(date.getDate()).padStart(2, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  return `${day}/${month}/${date.getFullYear()}`;
}

/**
 * The full Shortlist status sentence.
 *
 * A saved video says "Video saved · expires in 30 days" and carries the exact
 * DD/MM/YYYY date as its title. The day count is rounded, not floored: a fresh
 * 30-day window must read "30 days" for the whole first day rather than dropping
 * to 29 the moment a few milliseconds have passed.
 */
export function videoStatusDetail(item, now = Date.now()) {
  const status = String(item?.video_status || "none");
  const base = videoStatusTone(status);
  if (status !== "saved") return { ...base, title: null };
  const when = Date.parse(String(item?.expires_at || ""));
  if (!Number.isFinite(when)) return { ...base, title: null };
  const days = Math.max(0, Math.round((when - now) / 86_400_000));
  const suffix = days === 1 ? "1 day" : `${days} days`;
  return {
    ...base,
    label: days > 0 ? `Video saved · expires in ${suffix}` : "Video saved · expires today",
    title: `Expires ${formatDay(item.expires_at)}`,
  };
}

/** The shortlist note is free text; keep it to one line and a sane length. */
export const NOTE_MAX_LENGTH = 280;

export function normalizeNote(value) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, NOTE_MAX_LENGTH);
}

/**
 * "+12K views since last scan", or null. Only a real number is ever shown: a reel
 * seen for the first time has no velocity, and a zero gain says nothing useful.
 */
export function formatVelocity(value) {
  if (value === null || value === undefined || value === "") return null;
  const gained = Number(value);
  if (!Number.isFinite(gained) || gained <= 0) return null;
  return `+${formatCount(gained)} views since last scan`;
}

/** The name of a category slug; falls back to a readable version of the slug. */
export function categoryLabel(slug, categories = []) {
  const key = String(slug || "");
  if (!key) return "";
  const match = (categories || []).find((cat) => cat?.slug === key);
  if (match?.label) return match.label;
  const words = key.replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// RUN 4 / Step 6: the forecast panel's formatting.
//
// Two problems solved here:
// * the narrative was rendered as plain text, so raw "###" and "**bold**" leaked;
// * a proposed publishing slot must be shown in Sri Lanka time and must never be
//   derived from the analysis time.

import { MIN_TIMING_SAMPLE, formatUtcBucketToSriLanka, replaceUtcBucketsWithSriLanka } from "./timingBucket.js";

/** Sri Lanka is a fixed UTC+05:30 offset with no daylight saving. */
export const SRI_LANKA_OFFSET_MIN = 330;

/**
 * Parse a stored instant and render it in Sri Lanka time as "Thu 22 Nov, 09:30".
 * Returns null for a missing or unparseable value, so the caller can omit the line
 * rather than show the analysis time by accident.
 */
export function formatSriLanka(value) {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const shifted = new Date(date.getTime() + SRI_LANKA_OFFSET_MIN * 60_000);
  const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const hh = String(shifted.getUTCHours()).padStart(2, "0");
  const mm = String(shifted.getUTCMinutes()).padStart(2, "0");
  return `${weekdays[shifted.getUTCDay()]} ${shifted.getUTCDate()} ${months[shifted.getUTCMonth()]}, ${hh}:${mm} (Sri Lanka time)`;
}

/**
 * The one slot the panel may show.
 *
 * Only a window that came from `get_timing_fit` on real posts qualifies. When the
 * timing fit says data is insufficient, there is no slot and the panel says so;
 * it must never fall back to "now" (the analysis time).
 */
export function proposedSlot(prediction) {
  const timing = prediction?.timingFit || prediction?.timing_fit || null;
  const bucket = timing && typeof timing === "object" ? timing.bucket : null;
  const sampleSize = Number(timing?.sample_size || 0);
  const sufficient = timing && typeof timing === "object"
    && sampleSize >= MIN_TIMING_SAMPLE
    && timing.avg_engagement_rate_in_bucket !== null
    && timing.avg_engagement_rate_in_bucket !== undefined;

  if (!sufficient || !bucket) {
    return {
      available: false,
      label: "Not enough post history to propose a window",
      note: timing?.note ? replaceUtcBucketsWithSriLanka(String(timing.note)) : null,
    };
  }
  const formatted = formatUtcBucketToSriLanka(bucket) || bucket;
  return {
    available: true,
    label: formatted,
    note: timing?.note ? replaceUtcBucketsWithSriLanka(String(timing.note)) : null,
    sampleSize,
  };
}

const LEGACY_BENCHMARK_RE = /competitor posts average\s+([\d,]+)\s*[-–]\s*([\d,]+)\s*views\s*\(category top:\s*([\d,]+)\s*views\s+across\s+([\d,]+)\s*posts\)/gi;

export function rewriteLegacyBenchmarkText(text) {
  if (!text || typeof text !== "string") return text;
  return text.replace(
    LEGACY_BENCHMARK_RE,
    (_, low, high, top, count) =>
      `Typical competitor post: ${low}–${high} views (middle half of ${count} posts); best post: ${top} views`,
  );
}

export function normalizeNarrativeText(text) {
  if (!text || typeof text !== "string") return "";
  return replaceUtcBucketsWithSriLanka(rewriteLegacyBenchmarkText(text));
}

export function parsePredictionSummaryRows(value) {
  const normalized = normalizeNarrativeText(typeof value === "string" ? value.trim() : "");
  if (!normalized) return { heading: null, rows: [] };
  let heading = null;
  const rows = [];
  for (const rawLine of normalized.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const bullet = line.match(/^[-*]\s+\*\*([^*]+?):?\*\*:?\s*(.+)$/);
    if (bullet) {
      rows.push({
        label: bullet[1].replace(/:$/, "").trim(),
        value: bullet[2].trim(),
      });
      continue;
    }
    if (!heading && !line.startsWith("-") && !line.startsWith("*")) {
      heading = line.replace(/^#{1,6}\s+/, "").replace(/\*\*/g, "").replace(/:$/, "").trim();
    }
  }
  return { heading, rows };
}

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (char) => ESCAPES[char]);
}

function inline(text) {
  // Bold then italic, on already-escaped text, so no tag can be injected.
  return escapeHtml(text)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>")
    .replace(/`([^`]+)`/g, "<code>$1</code>");
}

/**
 * Render the stored narrative as minimal, SAFE markdown HTML.
 *
 * Supported: headings (#..######), unordered lists (- / *), bold, italic, inline
 * code and blank-line paragraphs. Everything is escaped first, so a narrative can
 * never inject markup. Raw "###" can no longer appear as literal text.
 */
export function renderNarrativeMarkdown(value) {
  const raw = normalizeNarrativeText(typeof value === "string" ? value.trim() : "");
  if (!raw) return "";
  const blocks = [];
  let list = [];

  const flushList = () => {
    if (list.length) {
      blocks.push(`<ul>${list.map((item) => `<li>${inline(item)}</li>`).join("")}</ul>`);
      list = [];
    }
  };

  for (const line of raw.split(/\r?\n/)) {
    const text = line.trim();
    if (!text) {
      flushList();
      continue;
    }
    const heading = text.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flushList();
      blocks.push(`<h4>${inline(heading[2])}</h4>`);
      continue;
    }
    const bullet = text.match(/^[-*]\s+(.*)$/);
    if (bullet) {
      list.push(bullet[1]);
      continue;
    }
    flushList();
    blocks.push(`<p>${inline(text)}</p>`);
  }
  flushList();
  return blocks.join("");
}

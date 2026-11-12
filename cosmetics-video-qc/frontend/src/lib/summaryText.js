const LABEL_PATTERN = /\*\*([^*\n]+?)\*\*:?\s*/g;

function ordinalSuffix(value) {
  const n = Math.abs(Math.trunc(Number(value)));
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return "th";
  const mod10 = n % 10;
  if (mod10 === 1) return "st";
  if (mod10 === 2) return "nd";
  if (mod10 === 3) return "rd";
  return "th";
}

export function formatOrdinalText(value) {
  return String(value || "").replace(/\b(\d+)(?:\.\d+)?(?:st|nd|rd|th)\b/gi, (_match, integer) => {
    return `${integer}${ordinalSuffix(integer)}`;
  });
}

function cleanText(value) {
  return formatOrdinalText(
    String(value || "")
      .replace(/\s+/g, " ")
      .replace(/^[-–—]\s*/, "")
      .replace(/\s*[-–—]\s*$/, "")
      .trim(),
  );
}

/**
 * Parse the stored forecast narrative into safe display rows.
 * `**Label:** text` becomes {label, text}; ` - ` separators become row breaks.
 * When the pattern is absent, one plain-text row is returned.
 */
export function parseSummaryRows(value) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return [];

  const matches = [...raw.matchAll(LABEL_PATTERN)];
  if (matches.length === 0) {
    const parts = raw.split(/\s+[-–—]\s+/).map(cleanText).filter(Boolean);
    if (parts.length > 1) return parts.map((text) => ({ label: null, text }));
    return [{ label: null, text: formatOrdinalText(raw.replace(/\s+/g, " ")) }];
  }

  const rows = [];
  const preamble = raw.slice(0, matches[0].index).trim();
  if (preamble) rows.push({ label: null, text: cleanText(preamble) });

  matches.forEach((match, index) => {
    const start = match.index + match[0].length;
    const end = index + 1 < matches.length ? matches[index + 1].index : raw.length;
    const body = raw.slice(start, end).trim().replace(/^[-–—]\s*/, "").replace(/\s*[-–—]\s*$/, "");
    const label = formatOrdinalText(match[1].replace(/:\s*$/, "").trim());
    const pieces = body.split(/\s+[-–—]\s+/).map(cleanText).filter(Boolean);
    if (pieces.length === 0) {
      rows.push({ label, text: "" });
      return;
    }
    rows.push({ label, text: pieces[0] });
    pieces.slice(1).forEach((piece) => rows.push({ label: null, text: piece }));
  });

  return rows.filter((row) => row.label || row.text);
}

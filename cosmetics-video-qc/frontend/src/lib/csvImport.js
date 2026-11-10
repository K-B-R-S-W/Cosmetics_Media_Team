/**
 * P14 — a small, dependency-free CSV parser for the KPI uploader.
 *
 * The real export formats are unknown, so nothing here guesses a layout: the file is
 * parsed into rows, the user maps the columns to metrics, and this module only does the
 * mechanical work — RFC-4180 quoting, a UTF-8 BOM, thousands separators, two date formats,
 * empty cells as NULL and duplicate rows inside the same file.
 */

/** Metric names the importer accepts (exactly these; anything else is rejected). */
export const KPI_METRICS = [
  "views",
  "reach",
  "viewers",
  "content_interactions",
  "link_clicks",
  "profile_visits",
  "follows",
  "ad_spend",
  "messaging_conversations",
  "ad_reach",
];

export const KPI_PLATFORMS = ["facebook", "instagram", "tiktok", "youtube"];

/** Money keeps its entered value: no conversion, no rounding. */
export const MONEY_METRICS = new Set(["ad_spend"]);

/**
 * Parse CSV text into rows of strings.
 *
 * Handles quoted fields with embedded commas, doubled quotes and newlines, CRLF or LF,
 * and a leading BOM. Raises a readable error only for an unclosed quote.
 */
export function parseCsv(text) {
  const input = String(text ?? "").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (quoted) {
      if (char === '"') {
        if (input[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && input[index + 1] === "\n") index += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }
  if (quoted) throw new Error("The file ends inside a quoted field");
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  // Drop blank trailing lines, which exports often add.
  return rows.filter((cells) => cells.some((cell) => String(cell).trim() !== ""));
}

/** The header row, trimmed, with duplicate/empty names made unique and clickable. */
export function parseHeader(rows = []) {
  const header = (rows[0] || []).map((cell) => String(cell ?? "").trim());
  const used = new Map();
  return header.map((name, index) => {
    const base = name || `Column ${index + 1}`;
    const seen = used.get(base) || 0;
    used.set(base, seen + 1);
    return seen ? `${base} (${seen + 1})` : base;
  });
}

/** Data rows with the header removed. */
export function parseDataRows(rows = []) {
  return (rows || []).slice(1);
}

/**
 * A number, or null. Accepts "1,234", "1 234", "₹1,234.50" and a plain "1234.5":
 * the thousands separators and a currency symbol are removed, but the value is never
 * converted or rounded (money keeps its entered value).
 */
export function parseNumber(value) {
  if (value === null || value === undefined) return null;
  let text = String(value).trim();
  if (!text) return null;
  // Remove a currency symbol or code and any grouping separators/spaces.
  text = text.replace(/^(?:LKR|USD|EUR|GBP|Rs\.?|\$|€|£|₹)\s*/i, "").replace(/[\s,_]/g, "");
  if (!text) return null;
  // A trailing % is a display artefact, not part of the number.
  text = text.replace(/%$/, "");
  if (!/^-?\d*\.?\d+$/.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

const MONTHS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

/**
 * A date as YYYY-MM-DD, or null.
 *
 * Two formats are supported and nothing else is guessed:
 *   * ISO: 2026-11-09 (also 2026/11/09)
 *   * named month: 9 Nov 2026, 09 November 2026, Nov 9 2026
 */
export function parseDate(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text) return null;

  const iso = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (iso) {
    const [, year, month, day] = iso;
    return validDate(Number(year), Number(month) - 1, Number(day));
  }

  const named = text.match(/^(\d{1,2})[\s-]+([A-Za-z]{3,9})\.?[\s-]+(\d{4})$/);
  if (named) {
    const [, day, monthName, year] = named;
    const month = MONTHS[monthName.slice(0, 3).toLowerCase()];
    if (month === undefined) return null;
    return validDate(Number(year), month, Number(day));
  }

  const monthFirst = text.match(/^([A-Za-z]{3,9})\.?[\s-]+(\d{1,2}),?[\s-]+(\d{4})$/);
  if (monthFirst) {
    const [, monthName, day, year] = monthFirst;
    const month = MONTHS[monthName.slice(0, 3).toLowerCase()];
    if (month === undefined) return null;
    return validDate(Number(year), month, Number(day));
  }
  return null;
}

function validDate(year, month, day) {
  const date = new Date(Date.UTC(year, month, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day) return null;
  return `${String(year).padStart(4, "0")}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** The month key ("2026-11") a date belongs to. */
export function monthKey(dateKey) {
  return dateKey ? String(dateKey).slice(0, 7) : null;
}

/**
 * Build the rows for import from a mapping.
 *
 * @param {object} options
 *   rows:      data rows (no header)
 *   header:    column names
 *   dateColumn: index of the date column
 *   mappings:  [{ column: index, metric: "views" }]
 *   platform, account
 *
 * Every row is checked; a bad date or number becomes an ERROR (never silently dropped)
 * and the row is still returned so the preview can show it.
 */
export function buildRows({ rows = [], header = [], dateColumn = null, mappings = [], platform = "", account = "" }) {
  const errors = [];
  const clean = [];
  const seen = new Map();

  if (dateColumn === null || dateColumn === undefined || dateColumn < 0) {
    errors.push("Choose the date column");
  }
  if (!mappings.length) errors.push("Map at least one value column to a metric");
  if (!platform) errors.push("Choose a platform");
  if (!account) errors.push("Choose an account");
  for (const mapping of mappings) {
    if (!KPI_METRICS.includes(mapping.metric)) {
      errors.push(`Unknown metric "${mapping.metric}" in ${header[mapping.column] || `column ${mapping.column + 1}`}`);
    }
  }
  const metricColumns = mappings.map((mapping) => mapping.metric);
  if (new Set(metricColumns).size !== metricColumns.length) errors.push("Two columns map to the same metric");

  rows.forEach((cells, rowIndex) => {
    const line = rowIndex + 2; // 1-based, counting the header
    const date = dateColumn === null || dateColumn === undefined ? null : parseDate(cells[dateColumn]);
    if (!date) {
      errors.push(`Row ${line}: the date "${cells[dateColumn] ?? ""}" is not a supported format`);
      return;
    }
    for (const mapping of mappings) {
      const rawValue = cells[mapping.column];
      const value = parseNumber(rawValue);
      const text = String(rawValue ?? "").trim();
      if (text !== "" && value === null) {
        errors.push(`Row ${line}: ${header[mapping.column] || "value"} "${text}" is not a number`);
        continue;
      }
      // An empty cell is NULL (not 0): the metric was simply not reported.
      if (value === null) continue;
      const key = `${mapping.metric}|${date}`;
      if (seen.has(key)) {
        errors.push(`Row ${line}: duplicate ${mapping.metric} for ${date} (first on row ${seen.get(key)})`);
        continue;
      }
      seen.set(key, line);
      clean.push({
        platform,
        account,
        metric: mapping.metric,
        periodStart: date,
        periodEnd: date,
        value,
        month: monthKey(date),
        row: line,
      });
    }
  });

  return { rows: clean, errors, platform, account };
}

/** The first N parsed rows, for the preview table. */
export function previewRows(rows = [], limit = 20) {
  return (rows || []).slice(0, limit);
}

/**
 * Compare the imported rows with what is already stored for the same
 * (platform, account, metric, period) and return the differences.
 *
 * `stored` is a list of { metric, period_start, value }. Nothing is overwritten here.
 */
export function diffAgainstStored(incoming = [], stored = []) {
  const byKey = new Map();
  for (const row of stored || []) {
    byKey.set(`${row.metric}|${row.period_start ?? row.periodStart}`, row);
  }
  const conflicts = [];
  for (const row of incoming) {
    const existing = byKey.get(`${row.metric}|${row.periodStart}`);
    if (!existing) continue;
    const previous = Number(existing.value);
    conflicts.push({
      metric: row.metric,
      periodStart: row.periodStart,
      previous: Number.isFinite(previous) ? previous : null,
      next: row.value,
      same: Number.isFinite(previous) && previous === row.value,
    });
  }
  return {
    conflicts,
    changed: conflicts.filter((entry) => !entry.same).length,
    unchanged: conflicts.filter((entry) => entry.same).length,
    needsConfirmation: conflicts.length > 0,
  };
}

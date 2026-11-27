import {
  CONFIDENCE_LABELS,
  EDITION_LABELS,
  EVENT_LABELS,
  REASON_LABELS,
  RECORD_STATUS,
  STOCK_LABELS,
} from "./constants.js";

const lkr = new Intl.NumberFormat("en-LK", {
  style: "currency",
  currency: "LKR",
  maximumFractionDigits: 0,
});

const lkr2 = new Intl.NumberFormat("en-LK", {
  style: "currency",
  currency: "LKR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const int = new Intl.NumberFormat("en-LK");

export function formatLkr(value, { decimals = 0 } = {}) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  return decimals ? lkr2.format(number) : lkr.format(number);
}

export function formatNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? int.format(number) : "—";
}

/**
 * "1 offer", "2 offers", "1 store", "0 stores".
 *
 * 0b.11: the dashboard line read "1 offers / 1 stores". A count label is now
 * built here once so every place that shows a count agrees.
 */
export function plural(value, singular, pluralForm = `${singular}s`) {
  const number = Number(value);
  const word = number === 1 ? singular : pluralForm;
  return `${formatNumber(value)} ${word}`;
}

export function formatPct(value, { signed = false, digits = 1 } = {}) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  const sign = signed && number > 0 ? "+" : "";
  return `${sign}${number.toFixed(digits)}%`;
}

export function formatGap(value, pct) {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  // A real minus sign reads better than a hyphen next to "LKR", which is
  // otherwise ambiguous in a table column.
  const amount = formatLkr(Math.abs(number));
  const sign = number > 0 ? "+" : number < 0 ? "−" : "";
  const suffix = Number.isFinite(Number(pct))
    ? ` (${formatPct(Number(pct), { signed: true }).replace("-", "−")})`
    : "";
  return `${sign}${amount}${suffix}`;
}

export function formatUnitPrice(value) {
  const number = Number(value);
  return Number.isFinite(number) ? `${formatLkr(number, { decimals: 2 })}/100 ml·g` : "—";
}

export function formatAge(value, now = new Date()) {
  if (!value) return "—";
  const then = new Date(value);
  if (Number.isNaN(then.getTime())) return "—";
  const minutes = Math.max(0, Math.floor((now.getTime() - then.getTime()) / 60000));
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export function formatDateTime(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("en-LK", {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString("en-LK", {
    year: "numeric",
    month: "short",
    day: "2-digit",
  });
}

export function formatDuration(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return "—";
  if (value < 60) return `${Math.round(value)}s`;
  const minutes = Math.floor(value / 60);
  const rest = Math.round(value % 60);
  return rest ? `${minutes}m ${rest}s` : `${minutes}m`;
}

export function statusLabel(status) {
  return RECORD_STATUS[status] || status || "—";
}

export function stockLabel(stock) {
  return STOCK_LABELS[stock] || stock || "Unknown";
}

export function editionLabel(edition) {
  return EDITION_LABELS[edition] || edition || "Not stated";
}

export function confidenceLabel(confidence) {
  return CONFIDENCE_LABELS[confidence] || confidence || "—";
}

export function reasonLabel(reason) {
  return REASON_LABELS[reason] || reason || "—";
}

export function eventLabel(event) {
  return EVENT_LABELS[event] || event || "—";
}

export function truncate(value, length = 72) {
  const text = String(value ?? "");
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

export function statusTone(status) {
  switch (status) {
    case "matched":
    case "complete":
    case "in_stock":
      return { color: "#6ee7b7", background: "rgba(16,185,129,0.12)", border: "1px solid rgba(16,185,129,0.35)" };
    case "could_not_verify":
    case "partial":
    case "unknown":
      return { color: "#fcd34d", background: "rgba(245,158,11,0.12)", border: "1px solid rgba(245,158,11,0.35)" };
    case "excluded":
    case "blocked":
    case "failed":
    case "out_of_stock":
      return { color: "#fca5a5", background: "rgba(239,68,68,0.12)", border: "1px solid rgba(239,68,68,0.35)" };
    default:
      return { color: "#cbd5e1", background: "rgba(148,163,184,0.12)", border: "1px solid rgba(148,163,184,0.3)" };
  }
}

export function scoreLabel(score) {
  const value = Number(score);
  return Number.isFinite(value) ? `${Math.round(value * 100)}%` : "—";
}

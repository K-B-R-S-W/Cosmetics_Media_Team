/**
 * Monthly Social Report: pure helpers shared by the API routes, the cron and the dialog.
 * No I/O here, so it is unit-testable and safe to import from client components.
 */

export const REPORT_STATUS = Object.freeze({
  QUEUED: "queued",
  RUNNING: "running",
  COMPLETED: "completed",
  FAILED: "failed",
});

export const REPORT_ACTIVE_STATUSES = [REPORT_STATUS.QUEUED, REPORT_STATUS.RUNNING];
export const REPORT_MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
export const REPORT_PICKER_MONTHS = 12;

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export function isValidReportMonth(month) {
  return typeof month === "string" && REPORT_MONTH_PATTERN.test(month);
}

/** "2026-11" -> "November 2026"; anything else -> "--". */
export function reportMonthLabel(month) {
  if (!isValidReportMonth(month)) return "--";
  return `${MONTH_NAMES[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`;
}

/** The Sri Lanka calendar month of a moment, as "YYYY-MM". */
export function colomboMonthOf(now = Date.now()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Colombo", year: "numeric", month: "2-digit",
  }).formatToParts(new Date(now));
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  return `${year}-${month}`;
}

export function previousReportMonth(month) {
  if (!isValidReportMonth(month)) return null;
  const year = Number(month.slice(0, 4));
  const index = Number(month.slice(5));
  return index === 1 ? `${year - 1}-12` : `${year}-${String(index - 1).padStart(2, "0")}`;
}

/** The last COMPLETE month in Sri Lanka time: the default for a new report. */
export function lastFullMonth(now = Date.now()) {
  return previousReportMonth(colomboMonthOf(now));
}

/** Newest first: the current (unfinished) month, then the last `count - 1` full months. */
export function reportMonthOptions(now = Date.now(), count = REPORT_PICKER_MONTHS) {
  const options = [];
  let cursor = colomboMonthOf(now);
  for (let index = 0; index < count && cursor; index += 1) {
    options.push(cursor);
    cursor = previousReportMonth(cursor);
  }
  return options;
}

/** A report may be requested for the current month (marked in progress) or earlier, never the future. */
export function isRequestableMonth(month, now = Date.now()) {
  return isValidReportMonth(month) && month <= colomboMonthOf(now);
}

export function isMonthInProgress(month, now = Date.now()) {
  return month === colomboMonthOf(now);
}

export function socialReportDownloadName(month) {
  return isValidReportMonth(month) ? `social-report-${month}.pdf` : "social-report.pdf";
}

export const REPORT_STATUS_LABELS = Object.freeze({
  [REPORT_STATUS.QUEUED]: "Waiting for the worker",
  [REPORT_STATUS.RUNNING]: "Building the report",
  [REPORT_STATUS.COMPLETED]: "Ready",
  [REPORT_STATUS.FAILED]: "Failed",
});

export function reportStatusLabel(status) {
  return REPORT_STATUS_LABELS[status] || "Unknown";
}

export function isActiveReport(row) {
  return REPORT_ACTIVE_STATUSES.includes(row?.status);
}

/** Shape one DB row for the browser. Never forwards the storage key or error internals. */
export function toReportView(row) {
  return {
    id: row.id,
    month: row.month,
    monthLabel: reportMonthLabel(row.month),
    status: row.status,
    statusLabel: reportStatusLabel(row.status),
    hasPdf: row.status === REPORT_STATUS.COMPLETED && Boolean(row.pdf_key),
    narrativeStatus: row.narrative_status || null,
    requestedBy: row.requested_by || null,
    createdAt: row.created_at,
    finishedAt: row.finished_at || null,
    error: row.status === REPORT_STATUS.FAILED ? (row.error_message || "The report could not be built") : null,
  };
}

/** Pick the freshest report per month so the picker shows one line per month. */
export function latestPerMonth(rows = []) {
  const byMonth = new Map();
  for (const row of rows) {
    const current = byMonth.get(row.month);
    if (!current || String(row.createdAt || row.created_at) > String(current.createdAt || current.created_at)) {
      byMonth.set(row.month, row);
    }
  }
  return byMonth;
}

/** The Sri Lanka day of the month (1-31) of a moment. */
export function colomboDayOf(now = Date.now()) {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Colombo", day: "2-digit" }).format(new Date(now));
  return Number(day);
}

/**
 * The month the cron should build, or null. Only on the 1st (Sri Lanka time), and only for
 * the month that just ended.
 */
export function cronReportMonth(now = Date.now()) {
  return colomboDayOf(now) === 1 ? lastFullMonth(now) : null;
}

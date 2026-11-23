// RUN 7 — the downloaded PDF must carry the video name and the report time, not
// the storage UUID. The storage key stays reports/<video_id>.pdf; only the
// Content-Disposition on the presigned GET changes.

const UUID_PREFIX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_/i;
const ASCII_ALLOWED = /[^A-Za-z0-9._ -]/g;
const FALLBACK_STEM = "video-qc-report";
const MAX_ASCII_NAME = 80;

function cleanText(value) {
  return String(value ?? "").replace(/[\r\n]+/g, " ").trim();
}

/**
 * The uploaded file name without its UUID prefix and without its extension.
 * The prefix rule mirrors display_filename() in backend/export/export_pdf.py.
 */
export function pdfVideoBaseName(filename) {
  let text = cleanText(filename);
  if (!text) return "";
  text = text.split(/[\\/]/).pop() || "";
  text = text.replace(UUID_PREFIX, "");
  const dot = text.lastIndexOf(".");
  if (dot > 0) text = text.slice(0, dot);
  return text.trim();
}

function colomboParts(date) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Colombo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") parts[part.type] = part.value;
  }
  return `${parts.year}-${parts.month}-${parts.day}_${parts.hour}${parts.minute}`;
}

/** The report's created time in Asia/Colombo, as YYYY-MM-DD_HHmm. */
export function pdfReportStamp(createdAt, now = new Date()) {
  const parsed = createdAt === undefined || createdAt === null || createdAt === ""
    ? now
    : new Date(createdAt);
  const date = parsed instanceof Date && !Number.isNaN(parsed.getTime()) ? parsed : now;
  return colomboParts(date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date());
}

/** <video>_QC-report_<date>_<time>.pdf, falling back to video-qc-report_... */
export function pdfDownloadName({ filename, createdAt, now = new Date() } = {}) {
  const base = pdfVideoBaseName(filename);
  const stamp = pdfReportStamp(createdAt, now);
  return base
    ? `${base}_QC-report_${stamp}.pdf`
    : `${FALLBACK_STEM}_${stamp}.pdf`;
}

/** Header-safe plain ASCII fallback: [A-Za-z0-9._ -], max 80 chars. */
export function asciiPdfFilename(filename) {
  let ascii = cleanText(filename).replace(ASCII_ALLOWED, "_").replace(/_+/g, "_");
  if (!/[A-Za-z0-9]/.test(ascii)) ascii = `${FALLBACK_STEM}.pdf`;
  if (ascii.length <= MAX_ASCII_NAME) return ascii;
  const pdfIndex = ascii.toLowerCase().lastIndexOf(".pdf");
  const extension = pdfIndex >= 0 && ascii.length - pdfIndex === 4 ? ascii.slice(pdfIndex) : "";
  const stem = extension ? ascii.slice(0, pdfIndex) : ascii;
  return `${stem.slice(0, MAX_ASCII_NAME - extension.length)}${extension}`;
}

/** RFC 5987 percent-encoding, including the characters encodeURIComponent leaves. */
export function encodeRFC5987(value) {
  return encodeURIComponent(String(value ?? ""))
    .replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * inline keeps the PDF opening in the tab as today; filename is the ASCII
 * fallback and filename* carries the real (possibly Sinhala) name.
 */
export function contentDispositionFor(filename) {
  const value = cleanText(filename) || `${FALLBACK_STEM}.pdf`;
  return `inline; filename="${asciiPdfFilename(value)}"; filename*=UTF-8''${encodeRFC5987(value)}`;
}

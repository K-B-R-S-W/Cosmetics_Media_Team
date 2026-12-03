import { buildStoredPdfExportTarget, pdfKeyOf } from "./reportExport.js";
import { isStorageConfigured, objectExists, presignGet } from "./s3Server.js";

export const COMPETITOR_PDF_NOT_GENERATED_TEXT = "No PDF was generated for this report";
export const COMPETITOR_PDF_STORAGE_UNCONFIGURED_TEXT = "PDF storage is not configured";

export function competitorReportDownloadName(createdAt, reportId = "") {
  const date = createdAt ? new Date(createdAt) : null;
  if (date && !Number.isNaN(date.getTime())) {
    const ymd = date.toISOString().slice(0, 10);
    return `competitor-report-${ymd}.pdf`;
  }
  const shortId = String(reportId || "report").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 8) || "report";
  return `competitor-report-${shortId}.pdf`;
}

export function competitorPdfStatus({ pdfKey, storageConfigured = isStorageConfigured() } = {}) {
  const hasPdf = Boolean(pdfKeyOf({ pdf_key: pdfKey }));
  if (!storageConfigured) {
    return {
      hasPdf,
      pdfAvailable: false,
      pdfUnavailableReason: COMPETITOR_PDF_STORAGE_UNCONFIGURED_TEXT,
    };
  }
  if (!hasPdf) {
    return {
      hasPdf: false,
      pdfAvailable: false,
      pdfUnavailableReason: COMPETITOR_PDF_NOT_GENERATED_TEXT,
    };
  }
  return {
    hasPdf: true,
    pdfAvailable: true,
    pdfUnavailableReason: null,
  };
}

export async function buildCompetitorPdfExportTarget({
  reportId,
  loadReportRow,
  presign = presignGet,
  objectExists: checkObject = objectExists,
  storageConfigured = isStorageConfigured,
} = {}) {
  return buildStoredPdfExportTarget({
    id: reportId,
    idField: "reportId",
    missingIdError: "Invalid report id",
    loadReportRow,
    downloadNameFor: (row, id) => competitorReportDownloadName(row?.created_at, id),
    notGeneratedError: COMPETITOR_PDF_NOT_GENERATED_TEXT,
    routeLabel: "competitors/reports/[reportId]/pdf",
    presign,
    objectExists: checkObject,
    storageConfigured,
  });
}

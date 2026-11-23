// P4.3: the report PDF lives at reports/<video_id>.pdf in object storage and its key
// is saved in reports.pdf_key by the worker. This module is the handler logic for
// GET /api/analyze/[jobId]/report/pdf: it returns a short-lived presigned GET URL and
// never a storage credential. A report without a key answers "PDF not generated".

import {
  REPORT_PDF_URL_TTL_SECONDS,
  isStorageConfigured,
  presignGet,
} from "./s3Server.js";
import { pdfDownloadName } from "./pdfDownloadName.js";

export function pdfKeyOf(reportRow) {
  const key = reportRow && typeof reportRow === "object" ? reportRow.pdf_key : null;
  if (typeof key !== "string") return null;
  const trimmed = key.trim();
  return trimmed ? trimmed : null;
}

export async function buildPdfExportTarget({ jobId, loadReportRow, presign = presignGet } = {}) {
  if (!jobId) {
    return { status: 400, body: { error: "Missing jobId" } };
  }
  if (!isStorageConfigured()) {
    return { status: 503, body: { error: "Object storage is not configured" } };
  }

  let reportRow = null;
  try {
    reportRow = await loadReportRow(jobId);
  } catch (err) {
    return { status: 500, body: { error: `Failed to query the report: ${err.message}` } };
  }
  if (!reportRow) {
    return { status: 404, body: { error: "Report not found" } };
  }

  const key = pdfKeyOf(reportRow);
  if (!key) {
    return {
      status: 409,
      body: {
        pdfAvailable: false,
        error: "PDF not generated for this report",
        jobId,
      },
    };
  }

  try {
    const downloadName = pdfDownloadName({
      filename: reportRow.filename,
      createdAt: reportRow.created_at,
    });
    // The storage key and the presigned URL shape are unchanged; only the GET
    // response carries the nice Content-Disposition.
    const url = await presign(key, undefined, { filename: downloadName });
    return {
      status: 200,
      body: {
        pdfAvailable: true,
        jobId,
        key,
        downloadName,
        url,
        expiresIn: REPORT_PDF_URL_TTL_SECONDS,
      },
    };
  } catch (err) {
    return { status: 502, body: { pdfAvailable: false, error: `Storage error: ${err.message}` } };
  }
}

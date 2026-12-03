// P4.3: the report PDF lives at reports/<video_id>.pdf in object storage and its key
// is saved in reports.pdf_key by the worker. This module is the handler logic for
// GET /api/analyze/[jobId]/report/pdf: it returns a short-lived presigned GET URL and
// never a storage credential. A report without a key answers "PDF not generated".
//
// RUN 11 / F-03: both failure branches used to interpolate err.message, which is the
// raw PostgREST/S3 text. They now log the real error with a request id and return a
// fixed sentence, matching src/lib/apiError.js.

import crypto from "node:crypto";

import {
  REPORT_PDF_URL_TTL_SECONDS,
  isStorageConfigured,
  objectExists,
  presignGet,
} from "./s3Server.js";
import { pdfDownloadName } from "./pdfDownloadName.js";

export const PDF_QUERY_ERROR_MESSAGE = "Could not load this report. Try again.";
export const PDF_STORAGE_ERROR_MESSAGE = "The PDF is temporarily unavailable. Try again.";
// RUN 11 / F-04: the key survives while the object may not (older buckets expired the
// reports/ prefix after 14 days). Say so instead of handing out a dead link.
export const PDF_EXPIRED_MESSAGE =
  "This PDF has expired and is no longer stored. Open the report to see the same findings.";

function loggedServerError(route, error) {
  const requestId = crypto.randomUUID();
  console.error(`[${route}] internal error (request ${requestId}):`, error);
  return requestId;
}

export function pdfKeyOf(reportRow) {
  const key = reportRow && typeof reportRow === "object" ? reportRow.pdf_key : null;
  if (typeof key !== "string") return null;
  const trimmed = key.trim();
  return trimmed ? trimmed : null;
}

export async function buildStoredPdfExportTarget({
  id,
  idField = "jobId",
  missingIdError = "Missing jobId",
  loadReportRow,
  downloadNameFor,
  notGeneratedError = "PDF not generated for this report",
  routeLabel = "analyze/[jobId]/report/pdf",
  presign = presignGet,
  objectExists: checkObject = objectExists,
  storageConfigured = isStorageConfigured,
} = {}) {
  if (!id) {
    return { status: 400, body: { error: missingIdError } };
  }
  if (!storageConfigured()) {
    return { status: 503, body: { error: "Object storage is not configured" } };
  }

  let reportRow = null;
  try {
    reportRow = await loadReportRow(id);
  } catch (err) {
    const requestId = loggedServerError(routeLabel, err);
    return { status: 500, body: { error: PDF_QUERY_ERROR_MESSAGE, requestId } };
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
        error: notGeneratedError,
        [idField]: id,
      },
    };
  }

  try {
    const downloadName = downloadNameFor(reportRow, id);
    // RUN 11 / F-04: verify the object before signing. A key without an object is an
    // expired PDF, not a server fault, so it answers 409 like "not generated".
    const present = await checkObject(key);
    if (!present) {
      return {
        status: 409,
        body: {
          pdfAvailable: false,
          expired: true,
          error: PDF_EXPIRED_MESSAGE,
          [idField]: id,
        },
      };
    }
    // The storage key and the presigned URL shape are unchanged; only the GET
    // response carries the nice Content-Disposition.
    const url = await presign(key, undefined, { filename: downloadName });
    return {
      status: 200,
      body: {
        pdfAvailable: true,
        [idField]: id,
        key,
        downloadName,
        url,
        expiresIn: REPORT_PDF_URL_TTL_SECONDS,
      },
    };
  } catch (err) {
    const requestId = loggedServerError(`${routeLabel} presign`, err);
    return {
      status: 502,
      body: { pdfAvailable: false, error: PDF_STORAGE_ERROR_MESSAGE, requestId },
    };
  }
}

export async function buildPdfExportTarget({
  jobId,
  loadReportRow,
  presign = presignGet,
  // Injectable so the tests never touch storage. The route uses the real HEAD.
  objectExists: checkObject = objectExists,
} = {}) {
  return buildStoredPdfExportTarget({
    id: jobId,
    idField: "jobId",
    missingIdError: "Missing jobId",
    loadReportRow,
    downloadNameFor: (reportRow) => pdfDownloadName({
      filename: reportRow.filename,
      createdAt: reportRow.created_at,
    }),
    notGeneratedError: "PDF not generated for this report",
    routeLabel: "analyze/[jobId]/report/pdf",
    presign,
    objectExists: checkObject,
  });
}

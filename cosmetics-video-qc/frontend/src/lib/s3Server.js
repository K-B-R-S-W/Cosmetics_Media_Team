import crypto from "node:crypto";

import { PutObjectCommand, GetObjectCommand, HeadObjectCommand, DeleteObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import { contentDispositionFor } from "./pdfDownloadName.js";

export const UPLOAD_URL_TTL_SECONDS = 900; // 15 minutes
export const REPORT_PDF_URL_TTL_SECONDS = 900; // 15 minutes
export const DEFAULT_MAX_UPLOAD_MB = 300;
export const ALLOWED_CONTENT_TYPES = ["video/mp4", "video/quicktime", "video/webm"];

let cachedClient = null;

function readEnv(name) {
  return (process.env[name] || "").trim();
}

export function storageEndpoint() {
  return readEnv("S3_ENDPOINT_URL") || readEnv("S3_ENDPOINT_URL_S3");
}

export function storageBucket() {
  return readEnv("S3_BUCKET");
}

export function maxUploadMb() {
  const parsed = Number(process.env.MAX_UPLOAD_MB);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_UPLOAD_MB;
}

export function isStorageConfigured() {
  return Boolean(
    storageEndpoint()
    && storageBucket()
    && readEnv("S3_ACCESS_KEY_ID")
    && readEnv("S3_SECRET_ACCESS_KEY"),
  );
}

export function getS3Client() {
  if (!isStorageConfigured()) {
    throw new Error(
      "Object storage is not configured. Set S3_ENDPOINT_URL, S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY.",
    );
  }
  if (cachedClient) return cachedClient;
  cachedClient = new S3Client({
    endpoint: storageEndpoint(),
    region: readEnv("S3_REGION") || "auto",
    forcePathStyle: true,
    credentials: {
      accessKeyId: readEnv("S3_ACCESS_KEY_ID"),
      secretAccessKey: readEnv("S3_SECRET_ACCESS_KEY"),
    },
  });
  return cachedClient;
}

export function resetS3Client() {
  cachedClient = null;
}

export function normalizeContentType(value) {
  return String(value || "").split(";")[0].trim().toLowerCase();
}

export function safeFileName(filename) {
  return String(filename || "video.mp4").replace(/[^a-zA-Z0-9._-]/g, "_") || "video.mp4";
}

export function buildObjectKey(videoId, filename) {
  return `uploads/${videoId}/${safeFileName(filename)}`;
}

export function validateUploadRequest({ contentType, fileSize } = {}) {
  const normalized = normalizeContentType(contentType || "video/mp4");
  if (!ALLOWED_CONTENT_TYPES.includes(normalized)) {
    return {
      ok: false,
      status: 400,
      error: `Unsupported video type. Allowed: ${ALLOWED_CONTENT_TYPES.join(", ")}`,
      contentType: normalized,
    };
  }
  const size = Number(fileSize);
  if (!Number.isFinite(size) || !Number.isInteger(size) || size < 0) {
    return {
      ok: false,
      status: 400,
      error: "fileSize must be a non-negative integer",
      contentType: normalized,
    };
  }
  if (size > maxUploadMb() * 1024 * 1024) {
    return {
      ok: false,
      status: 400,
      error: `File is larger than the ${maxUploadMb()} MB limit`,
      contentType: normalized,
    };
  }
  return { ok: true, contentType: normalized };
}

export async function presignPut(key, contentType, expiresIn = UPLOAD_URL_TTL_SECONDS) {
  return getSignedUrl(
    getS3Client(),
    new PutObjectCommand({
      Bucket: storageBucket(),
      Key: key,
      ContentType: contentType,
    }),
    { expiresIn },
  );
}

export async function uploadObject(key, body, contentType) {
  await getS3Client().send(
    new PutObjectCommand({
      Bucket: storageBucket(),
      Key: key,
      Body: body,
      ContentType: contentType,
    }),
  );
  return key;
}

// P4.3: presigned GET for a stored artifact (the report PDF). Never log the result.
// RUN 7: an optional { filename } adds a response Content-Disposition so Save uses
// the video name instead of the storage UUID. The key itself is unchanged.
export async function presignGet(key, expiresIn = REPORT_PDF_URL_TTL_SECONDS, { filename } = {}) {
  const input = {
    Bucket: storageBucket(),
    Key: key,
  };
  if (filename) {
    input.ResponseContentDisposition = contentDispositionFor(filename);
    input.ResponseContentType = "application/pdf";
  }
  return getSignedUrl(
    getS3Client(),
    new GetObjectCommand(input),
    { expiresIn },
  );
}

/**
 * Trends expiry: delete ONE saved video object.
 *
 * The owner approved exactly one deletion — the stored video under trends/videos/ —
 * and this helper refuses any other key so a caller bug can never remove an upload,
 * a PDF, a cover, or a competitor object. Rows are never deleted; only the object is.
 *
 * Returns { ok, deleted } / { ok: false, status, error }.
 */
export const TRENDS_VIDEO_PREFIX = "trends/videos/";

export async function deleteTrendsVideoObject(key) {
  const value = String(key || "");
  if (!value.startsWith(TRENDS_VIDEO_PREFIX) || value.length <= TRENDS_VIDEO_PREFIX.length) {
    return {
      ok: false,
      status: 400,
      error: "Refusing to delete a key outside trends/videos/",
    };
  }
  if (!isStorageConfigured()) {
    return { ok: false, status: 503, error: "Object storage is not configured" };
  }
  await getS3Client().send(
    new DeleteObjectCommand({ Bucket: storageBucket(), Key: value }),
  );
  // S3 DeleteObject is idempotent: a key that is already gone still answers ok.
  return { ok: true, deleted: value };
}

/**
 * RUN 11 / F-04: does the object still exist?
 *
 * reports.pdf_key is written once and never cleared, so an older report can point at
 * an object the bucket lifecycle has already removed. The presign path HEADs first so
 * the operator gets "this PDF has expired" instead of a link that 403s.
 *
 * A 404/NoSuchKey answers false. Any other error is rethrown: a real storage outage
 * must not be misreported as "this report has no PDF".
 */
export async function objectExists(key) {
  try {
    await getS3Client().send(
      new HeadObjectCommand({ Bucket: storageBucket(), Key: key }),
    );
    return true;
  } catch (error) {
    const status = Number(error?.$metadata?.httpStatusCode) || 0;
    const code = String(error?.name || error?.Code || "");
    if (status === 404 || code === "NotFound" || code === "NoSuchKey") return false;
    throw error;
  }
}

/** The bytes of one stored object (small files only, e.g. a report PDF). Null when it is missing. */
export async function readObjectBytes(key) {
  try {
    const res = await getS3Client().send(new GetObjectCommand({ Bucket: storageBucket(), Key: key }));
    return Buffer.from(await res.Body.transformToByteArray());
  } catch (error) {
    const status = Number(error?.$metadata?.httpStatusCode) || 0;
    const code = String(error?.name || error?.Code || "");
    if (status === 404 || code === "NotFound" || code === "NoSuchKey") return null;
    throw error;
  }
}

/**
 * RUN 11 / F-24: the client PUT the file straight to storage, so the server has never
 * seen the bytes. Before queueing a paid job, confirm the object is really there and
 * that its size matches what the client declared.
 *
 * Returns { ok: true, size } | { ok: false, status, error }. A missing object is a 400
 * (the caller's upload did not land), not a 500.
 */
export async function verifyUploadedObject(key, declaredSize) {
  if (!isStorageConfigured()) {
    return { ok: false, status: 503, error: "Object storage is not configured" };
  }
  let head;
  try {
    head = await getS3Client().send(
      new HeadObjectCommand({ Bucket: storageBucket(), Key: key }),
    );
  } catch (error) {
    const status = Number(error?.$metadata?.httpStatusCode) || 0;
    const code = String(error?.name || error?.Code || "");
    if (status === 404 || code === "NotFound" || code === "NoSuchKey") {
      return {
        ok: false,
        status: 400,
        error: "The uploaded video was not found in storage. Upload it again.",
      };
    }
    throw error;
  }
  const size = Number(head?.ContentLength);
  if (Number.isFinite(size) && Number.isFinite(Number(declaredSize)) && Number(declaredSize) >= 0) {
    if (size !== Number(declaredSize)) {
      return {
        ok: false,
        status: 400,
        error: "The stored video size does not match the uploaded file. Upload it again.",
      };
    }
  }
  return { ok: true, size };
}

/**
 * Handler logic for POST /api/analyze/upload-url.
 * Returns { status, body } so the route stays a thin NextResponse adapter and the
 * behaviour is unit-testable without the Next runtime.
 */
export async function createUploadTarget({ filename, contentType, fileSize } = {}) {
  if (!isStorageConfigured()) {
    return { status: 503, body: { error: "Object storage is not configured" } };
  }

  if (fileSize === undefined || fileSize === null || fileSize === "") {
    return { status: 400, body: { error: "fileSize is required" } };
  }
  if (Number(fileSize) <= 0) {
    return { status: 400, body: { error: "fileSize must be greater than 0" } };
  }

  const validation = validateUploadRequest({ contentType: contentType || "video/mp4", fileSize });
  if (!validation.ok) {
    return { status: validation.status, body: { error: validation.error } };
  }

  const videoId = crypto.randomUUID();
  const jobId = crypto.randomUUID();
  const safeFilename = filename || "video.mp4";
  const key = buildObjectKey(videoId, safeFilename);
  const uploadUrl = await presignPut(key, validation.contentType);

  return {
    status: 200,
    body: {
      success: true,
      uploadUrl,
      path: key,
      videoId,
      jobId,
      filename: safeFilename,
      contentType: validation.contentType,
      expiresIn: UPLOAD_URL_TTL_SECONDS,
      maxUploadMb: maxUploadMb(),
    },
  };
}

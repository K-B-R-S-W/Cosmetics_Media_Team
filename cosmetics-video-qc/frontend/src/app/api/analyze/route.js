import { NextResponse, after } from "next/server";
import crypto from "crypto";
import { getServerSupabase } from "@/lib/supabaseServer";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { wakeWorkerSafely } from "@/lib/wakeWorker";
import { normalizeOptionalChecks } from "@/lib/optionalChecks";
import { resolveRecheck } from "@/lib/videoVersions";
import { duplicateJobPayload, findDuplicateActiveJobInDb } from "@/lib/duplicateJob";
import {
  isStorageConfigured,
  verifyUploadedObject,
} from "../../../lib/s3Server.js";

export const dynamic = "force-dynamic";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_PLATFORMS = new Set(["tiktok", "instagram", "facebook", "youtube"]);

function isUuid(value) {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

function normalizePlatforms(value) {
  const list = Array.isArray(value)
    ? value
    : String(value || "").split(",").map((item) => item.trim());
  const platforms = [...new Set(list.filter(Boolean).map((item) => String(item).trim().toLowerCase()))];
  return platforms.every((platform) => ALLOWED_PLATFORMS.has(platform)) ? platforms : null;
}

function serverError(requestId, context, error) {
  console.error(`[analyze] ${context} failed (request ${requestId}):`, error);
  return NextResponse.json({ error: "Internal server error", requestId }, { status: 500 });
}

// RUN 8: one queued/running job with the same display name is a duplicate unless
// the caller explicitly allows it. A failed lookup fails closed: starting an
// unguarded paid run is worse than asking the operator to retry.
async function duplicateResponse(supabase, requestId, filename, allowDuplicate) {
  if (allowDuplicate) return null;
  const { job, error } = await findDuplicateActiveJobInDb(supabase, filename);
  if (error) return serverError(requestId, "duplicate lookup", error);
  if (!job) return null;
  return NextResponse.json(duplicateJobPayload(job), { status: 409 });
}

export async function POST(request) {
  const requestId = crypto.randomUUID();
  try {
    const supabase = getServerSupabase();
    const contentType = request.headers.get("content-type") || "";

    let videoId = crypto.randomUUID();
    let jobId = crypto.randomUUID();
    let filename = "";
    let storagePath = "";
    let fileSize = 0;
    let platforms = ["tiktok", "instagram"];
    let checkExistingVideo = false;
    let optionalChecks = null;
    let allowDuplicate = false;
    // Set only for a fixed version (V2, V3...) of an already analysed video.
    let recheck = null;

    if (contentType.includes("application/json")) {
      const body = await request.json();
      if (!body.storagePath && !body.filePath) {
        return NextResponse.json({ error: "Missing storagePath for pre-uploaded video" }, { status: 400 });
      }
      if (body.videoId !== undefined) {
        if (!isUuid(body.videoId)) {
          return NextResponse.json({ error: "videoId must be a UUID" }, { status: 400 });
        }
        videoId = body.videoId;
        checkExistingVideo = true;
      }
      if (body.jobId !== undefined) {
        if (!isUuid(body.jobId)) {
          return NextResponse.json({ error: "jobId must be a UUID" }, { status: 400 });
        }
        jobId = body.jobId;
      }
      filename = body.filename || "uploaded_video.mp4";
      storagePath = body.storagePath || body.filePath;
      const hasTraversal = typeof storagePath === "string"
        && storagePath.split("/").some((segment) => segment === ".." || segment === "." || segment.includes("\\"));
      if (typeof storagePath !== "string" || hasTraversal || !storagePath.startsWith(`uploads/${videoId}/`)) {
        return NextResponse.json(
          { error: `storagePath must start with uploads/${videoId}/` },
          { status: 400 },
        );
      }
      if (body.fileSize !== undefined) {
        if (!Number.isInteger(body.fileSize) || body.fileSize < 0) {
          return NextResponse.json({ error: "fileSize must be a non-negative integer" }, { status: 400 });
        }
        fileSize = body.fileSize;
      }
      if (body.platforms !== undefined) {
        const normalized = normalizePlatforms(body.platforms);
        if (!normalized) {
          return NextResponse.json(
            { error: `platforms must be a subset of ${[...ALLOWED_PLATFORMS].join(", ")}` },
            { status: 400 },
          );
        }
        platforms = normalized;
      }
      // W8: the optional checks this job opts into, validated against the allow-list.
      optionalChecks = normalizeOptionalChecks(body.optionalChecks);
      allowDuplicate = body.allowDuplicate === true;

      if (body.recheckOfJobId !== undefined) {
        if (!isUuid(body.recheckOfJobId)) {
          return NextResponse.json({ error: "recheckOfJobId must be a UUID" }, { status: 400 });
        }
        if (body.fileSha256 != null && !/^[0-9a-f]{64}$/.test(String(body.fileSha256))) {
          return NextResponse.json({ error: "fileSha256 must be a SHA-256 hex string" }, { status: 400 });
        }
        recheck = await resolveRecheck(supabase, {
          jobId: body.recheckOfJobId, fileSize, fileSha256: body.fileSha256 || null,
        });
        if (recheck.status) return NextResponse.json(recheck.body, { status: recheck.status });
      } else {
        const duplicate = await duplicateResponse(supabase, requestId, filename, allowDuplicate);
        if (duplicate) return duplicate;
      }
    } else {
      // RUN 11 / F-24: the multipart branch is GONE. It buffered the whole video in
      // memory (Buffer.from(await file.arrayBuffer())) BEFORE validateUploadRequest()
      // could reject it, so an authenticated user could exhaust the function. Every UI
      // path now uses the presigned PUT from /api/analyze/upload-url, which streams to
      // storage; this route only ever receives the key and the declared size.
      return NextResponse.json(
        {
          error:
            "Uploads must be sent to /api/analyze/upload-url and registered here as JSON "
            + "with storagePath, videoId, fileSize and platforms.",
        },
        { status: 415 },
      );
    }

    if (checkExistingVideo) {
      const { data: existingVideo, error: existingError } = await supabase
        .from("videos")
        .select("id,file_path,storage_path")
        .eq("id", videoId)
        .maybeSingle();
      if (existingError) {
        return serverError(requestId, "video lookup", existingError);
      }
      const existingPath = existingVideo?.storage_path || existingVideo?.file_path || "";
      if (existingVideo && existingPath && existingPath !== storagePath) {
        return NextResponse.json(
          { error: "videoId already belongs to a different upload" },
          { status: 400 },
        );
      }
    }

    // RUN 11 / F-24: the client PUT the bytes directly to storage. Verify the object
    // exists and that its size matches the declared one BEFORE a paid job is queued.
    // A missing object is the caller's problem (400), not a server fault.
    // When storage is not configured at all, the upload-url route could not have
    // issued a target, so there is nothing to verify (local/CI without S3 env).
    try {
      if (isStorageConfigured()) {
        const verified = await verifyUploadedObject(storagePath, fileSize);
        if (!verified.ok) {
          return NextResponse.json({ error: verified.error }, { status: verified.status });
        }
      }
    } catch (verifyError) {
      return serverError(requestId, "upload verification", verifyError);
    }

    const { error: videoError } = await supabase.from("videos").upsert({
      id: videoId,
      filename: filename,
      file_path: storagePath,
      storage_path: storagePath,
      file_size_bytes: fileSize,
      ...(recheck ? recheck.link : {}),
    }, { onConflict: "id" });

    if (videoError) {
      return serverError(requestId, "video upsert", videoError);
    }

    // Attribution is read from the Supabase Auth session on the server.
    // A user id sent by the browser is ignored.
    const user = await getCurrentUser();

    const { error: jobError } = await supabase.from("analysis_jobs").insert({
      id: jobId,
      video_id: videoId,
      target_platforms: platforms,
      status: "queued",
      current_stage: "queued",
      progress_pct: 0,
      created_by: user?.id ?? null,
      created_by_email: user?.email ?? null,
      // W8: NULL when the caller selected nothing, which preserves today's
      // behaviour; otherwise only the allow-listed ids survive.
      // A fixed version always runs the same extra checks as the version before it.
      options: recheck ? recheck.options : optionalChecks === null ? null : { optional_checks: optionalChecks },
    });

    if (jobError) {
      return serverError(requestId, "job insert", jobError);
    }

    // W3: the wake must not block the submit response. `after()` runs it once the
    // response has been flushed, so a slow or failing Fly call cannot add latency
    // to the uploader's submit. A failure is recorded on the job row instead.
    const wakeJobId = jobId;
    after(async () => {
      await wakeWorkerSafely({
        source: "analyze",
        jobId: wakeJobId,
        wakeErrorWriter: async ({ message }) => {
          await supabase
            .from("analysis_jobs")
            .update({ wake_error: message })
            .eq("id", wakeJobId)
            .eq("status", "queued");
        },
      });
    });

    return NextResponse.json({
      success: true,
      jobId,
      videoId,
      filename,
      storagePath,
      platforms,
      status: "queued",
    });
  } catch (err) {
    return serverError(requestId, "request", err);
  }
}

import { NextResponse, after } from "next/server";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { getServerSupabase } from "@/lib/supabaseServer";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { wakeWorkerSafely } from "@/lib/wakeWorker";
import { normalizeOptionalChecks } from "@/lib/optionalChecks";
import { duplicateJobPayload, findDuplicateActiveJobInDb } from "@/lib/duplicateJob";
import { buildObjectKey, normalizeContentType, uploadObject, validateUploadRequest } from "../../../lib/s3Server.js";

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

      const duplicate = await duplicateResponse(supabase, requestId, filename, allowDuplicate);
      if (duplicate) return duplicate;
    } else {
      const formData = await request.formData();
      const file = formData.get("file");
      const platformsRaw = formData.get("platforms");

      if (platformsRaw) {
        let parsedPlatforms = platformsRaw;
        try {
          parsedPlatforms = JSON.parse(platformsRaw);
        } catch (e) {
          parsedPlatforms = String(platformsRaw).split(",").map((s) => s.trim());
        }
        const normalized = normalizePlatforms(parsedPlatforms);
        if (!normalized) {
          return NextResponse.json(
            { error: `platforms must be a subset of ${[...ALLOWED_PLATFORMS].join(", ")}` },
            { status: 400 },
          );
        }
        platforms = normalized;
      }

      const optionalRaw = formData.get("optionalChecks");
      if (optionalRaw) {
        let parsedChecks = optionalRaw;
        try {
          parsedChecks = JSON.parse(optionalRaw);
        } catch (e) {
          parsedChecks = String(optionalRaw).split(",").map((s) => s.trim());
        }
        optionalChecks = normalizeOptionalChecks(parsedChecks);
      }

      if (!file || typeof file === "string") {
        return NextResponse.json({ error: "No video file provided" }, { status: 400 });
      }

      filename = file.name;
      allowDuplicate = String(formData.get("allowDuplicate") || "") === "true";

      const duplicate = await duplicateResponse(supabase, requestId, filename, allowDuplicate);
      if (duplicate) return duplicate;

      const buffer = Buffer.from(await file.arrayBuffer());
      fileSize = buffer.length;
      const uploadValidation = validateUploadRequest({
        contentType: normalizeContentType(file.type || "video/mp4"),
        fileSize,
      });
      if (!uploadValidation.ok) {
        return NextResponse.json({ error: uploadValidation.error }, { status: uploadValidation.status });
      }
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      storagePath = buildObjectKey(videoId, file.name);

      await uploadObject(storagePath, buffer, uploadValidation.contentType);

      if (!process.env.VERCEL) {
        try {
          const backendDir = path.resolve(process.cwd(), "../backend");
          const uploadsDir = path.join(backendDir, "data", "uploads");
          if (fs.existsSync(uploadsDir)) {
            fs.writeFileSync(path.join(uploadsDir, `${Date.now()}_${safeName}`), buffer);
          }
        } catch (_) {}
      }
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

    const { error: videoError } = await supabase.from("videos").upsert({
      id: videoId,
      filename: filename,
      file_path: storagePath,
      storage_path: storagePath,
      file_size_bytes: fileSize,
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
      options: optionalChecks === null ? null : { optional_checks: optionalChecks },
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

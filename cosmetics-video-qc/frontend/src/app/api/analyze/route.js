import { NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { getServerSupabase } from "@/lib/supabaseServer";
import { getCurrentUser } from "@/lib/supabaseAuthServer";
import { wakeWorkerSafely } from "@/lib/wakeWorker";
import { onDemandWakeProvider } from "@/lib/onDemandWorker";
import { hasFreshWorkerHeartbeat } from "@/lib/workerHeartbeat";
import { buildObjectKey, normalizeContentType, uploadObject } from "../../../lib/s3Server.js";

export const dynamic = "force-dynamic";

export async function POST(request) {
  try {
    const supabase = getServerSupabase();
    const contentType = request.headers.get("content-type") || "";

    let videoId = crypto.randomUUID();
    let jobId = crypto.randomUUID();
    let filename = "";
    let storagePath = "";
    let fileSize = 0;
    let platforms = ["tiktok", "instagram"];

    if (contentType.includes("application/json")) {
      const body = await request.json();
      if (!body.storagePath && !body.filePath) {
        return NextResponse.json({ error: "Missing storagePath for pre-uploaded video" }, { status: 400 });
      }
      videoId = body.videoId || videoId;
      jobId = body.jobId || jobId;
      filename = body.filename || "uploaded_video.mp4";
      storagePath = body.storagePath || body.filePath;
      fileSize = body.fileSize || 0;
      if (body.platforms) {
        platforms = Array.isArray(body.platforms) ? body.platforms : String(body.platforms).split(",").map((s) => s.trim());
      }
    } else {
      const formData = await request.formData();
      const file = formData.get("file");
      const platformsRaw = formData.get("platforms");

      if (platformsRaw) {
        try {
          platforms = JSON.parse(platformsRaw);
        } catch (e) {
          platforms = String(platformsRaw).split(",").map((s) => s.trim());
        }
      }

      if (!file || typeof file === "string") {
        return NextResponse.json({ error: "No video file provided" }, { status: 400 });
      }

      filename = file.name;
      const buffer = Buffer.from(await file.arrayBuffer());
      fileSize = buffer.length;
      const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
      const contentType = normalizeContentType(file.type || "video/mp4");
      storagePath = buildObjectKey(videoId, file.name);

      await uploadObject(storagePath, buffer, contentType);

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

    const { error: videoError } = await supabase.from("videos").upsert({
      id: videoId,
      filename: filename,
      file_path: storagePath,
      storage_path: storagePath,
      file_size_bytes: fileSize,
    }, { onConflict: "id" });

    if (videoError) {
      return NextResponse.json(
        { error: `Database error creating video record: ${videoError.message}` },
        { status: 500 }
      );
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
    });

    if (jobError) {
      return NextResponse.json(
        { error: `Database error queueing analysis job: ${jobError.message}` },
        { status: 500 }
      );
    }

    const heartbeatFresh = onDemandWakeProvider(process.env) === "fly"
      ? await hasFreshWorkerHeartbeat(supabase)
      : false;
    await wakeWorkerSafely({ source: "analyze", jobId, heartbeatFresh });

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
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

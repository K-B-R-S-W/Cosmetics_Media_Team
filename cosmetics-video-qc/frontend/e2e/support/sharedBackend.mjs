/**
 * RUN 8 — one in-memory team backend installed on each browser context.
 *
 * The "server" is shared by all contexts in a test (same jobs, same reports),
 * but each context carries its own identity so `startedByMe` and the History BY
 * column are computed per signed-in user. It serves exactly the endpoints the
 * Analyzer page uses, including the duplicate guard and cancellation.
 */
import crypto from "node:crypto";
import { displayFilename, isActiveJobStalled } from "../../src/lib/activeJobs.js";
import { sameDisplayFilename } from "../../src/lib/duplicateJob.js";
import { E2E_USER } from "./fakeSupabase.mjs";

const ACTIVE = new Set(["queued", "running"]);

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

function reportPayload(job) {
  return {
    success: true,
    jobId: job.jobId,
    videoId: job.videoId,
    filename: displayFilename(job.filename),
    verdict: "READY",
    status: "completed",
    predictionStatus: "UNLOCKED",
    mustFixCount: 0,
    recommendedCount: 0,
    strategicCount: 0,
    findings: [],
    classification: {
      contentType: "product",
      productCategory: "skincare",
      confidence: 92,
      reasoning: "",
      needsManualReview: false,
    },
    prediction: null,
    intelligence: { noveltyScore: 80, presenterCluster: "Cluster_01" },
    audioLoudness: null,
    audioTruePeak: null,
    videoEvents: [],
    ctaVerdict: null,
    runAudit: {
      startedAt: job.startedAt,
      finishedAt: job.completedAt,
      git: null,
      stages: [],
    },
    quality: null,
    qcAiFindings: "off",
    warnings: [],
    summary: "Analysis successfully processed across all agents.",
  };
}

function parseRequest(request) {
  const type = String(request.headers()["content-type"] || "");
  if (type.includes("application/json")) {
    try {
      return { json: request.postDataJSON() || {} };
    } catch {
      return { json: {} };
    }
  }
  const raw = request.postDataBuffer()?.toString("latin1") || "";
  const field = (name) => {
    const match = raw.match(new RegExp(`name="${name}"\\r\\n\\r\\n([^\\r\\n]*)`));
    return match ? match[1] : null;
  };
  const file = raw.match(/name="file"; filename="([^"]+)"/);
  const platformsRaw = field("platforms");
  let platforms = null;
  if (platformsRaw) {
    try {
      platforms = JSON.parse(platformsRaw);
    } catch {
      platforms = platformsRaw.split(",").map((value) => value.trim());
    }
  }
  return {
    filename: file ? file[1] : null,
    platforms,
    allowDuplicate: field("allowDuplicate") === "true",
  };
}

export function createSharedBackend({ now = Date.now() } = {}) {
  const jobs = new Map();
  const reports = [];
  const activeRequests = [];
  let clock = now;

  function nextTime() {
    clock += 1;
    return new Date(clock).toISOString();
  }

  function createJob({ filename, platforms = null, user = E2E_USER, jobId = null, videoId = null }) {
    const job = {
      jobId: jobId || crypto.randomUUID(),
      videoId: videoId || crypto.randomUUID(),
      filename: filename || "unknown.mp4",
      status: "queued",
      currentStage: "queued",
      progressPct: 0,
      createdAt: nextTime(),
      startedAt: null,
      heartbeatAt: null,
      completedAt: null,
      targetPlatforms: Array.isArray(platforms) && platforms.length
        ? platforms.map((value) => String(value).toLowerCase())
        : ["tiktok", "instagram"],
      createdBy: { id: user.id, email: user.email },
      error: null,
    };
    jobs.set(job.jobId, job);
    return job;
  }

  function seedReport({ filename, user = E2E_USER, createdAt = nextTime(), verdict = "READY" }) {
    const report = {
      id: crypto.randomUUID(),
      jobId: crypto.randomUUID(),
      videoId: crypto.randomUUID(),
      filename,
      createdAt,
      verdict,
      status: "completed",
      targetPlatforms: ["tiktok", "instagram"],
      createdBy: { id: user.id, email: user.email },
    };
    reports.push(report);
    return report;
  }

  function advance(jobId, stage, pct) {
    const job = jobs.get(jobId);
    if (!job || job.status === "completed" || job.status === "failed" || job.status === "cancelled") return job;
    job.status = "running";
    job.startedAt = job.startedAt || nextTime();
    job.heartbeatAt = nextTime();
    job.currentStage = stage;
    job.progressPct = pct;
    return job;
  }

  function complete(jobId) {
    const job = jobs.get(jobId);
    if (!job || job.status === "completed") return job;
    job.status = "completed";
    job.currentStage = "completed";
    job.progressPct = 100;
    job.completedAt = nextTime();
    job.heartbeatAt = job.completedAt;
    job.startedAt = job.startedAt || job.completedAt;
    reports.push({
      id: crypto.randomUUID(),
      jobId: job.jobId,
      videoId: job.videoId,
      filename: job.filename,
      createdAt: job.completedAt,
      verdict: "READY",
      status: "completed",
      targetPlatforms: job.targetPlatforms,
      createdBy: job.createdBy,
    });
    return job;
  }

  function fail(jobId, message = "Test pipeline failure") {
    const job = jobs.get(jobId);
    if (!job) return job;
    job.status = "failed";
    job.currentStage = "failed";
    job.error = message;
    job.completedAt = nextTime();
    job.heartbeatAt = job.completedAt;
    job.startedAt = job.startedAt || job.completedAt;
    return job;
  }

  function cancel(jobId) {
    const job = jobs.get(jobId);
    if (!job) return null;
    if (!ACTIVE.has(job.status)) return job;
    job.status = "cancelled";
    job.currentStage = "cancelled";
    job.error = "Cancelled by user";
    job.completedAt = nextTime();
    job.heartbeatAt = job.completedAt;
    return job;
  }

  function setHeartbeat(jobId, iso) {
    const job = jobs.get(jobId);
    if (job) job.heartbeatAt = iso;
    return job;
  }

  function activePayload(identity) {
    return [...jobs.values()]
      .filter((job) => ACTIVE.has(job.status))
      .sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt))
      .slice(0, 10)
      .map((job) => ({
        jobId: job.jobId,
        filename: displayFilename(job.filename),
        startedBy: job.createdBy.email,
        startedByMe: Boolean(identity && job.createdBy.id === identity.id),
        status: job.status,
        currentStage: job.currentStage,
        progressPct: job.progressPct,
        createdAt: job.createdAt,
        startedAt: job.startedAt,
        heartbeatAt: job.heartbeatAt,
        targetPlatforms: job.targetPlatforms,
        stalled: isActiveJobStalled(job, clock),
      }));
  }

  function historyPayload() {
    return [...reports]
      .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
      .map((report) => ({
        id: report.id,
        job_id: report.jobId,
        video_id: report.videoId,
        platform: "all",
        verdict: report.verdict,
        status: report.status,
        must_fix_count: 0,
        pdf_key: null,
        created_at: report.createdAt,
        videos: { filename: report.filename },
        analysis_jobs: {
          created_by_email: report.createdBy.email,
          target_platforms: report.targetPlatforms,
          status: report.status,
          created_at: report.createdAt,
          started_at: report.createdAt,
          completed_at: report.createdAt,
        },
      }));
  }

  function findActiveByFilename(filename) {
    return [...jobs.values()].find(
      (job) => ACTIVE.has(job.status) && sameDisplayFilename(job.filename, filename),
    ) || null;
  }

  return {
    jobs,
    reports,
    activeRequests,
    createJob,
    seedReport,
    advance,
    complete,
    fail,
    cancel,
    setHeartbeat,
    activePayload,
    historyPayload,
    findActiveByFilename,
  };
}

export async function installSharedBackend(context, backend, identity) {
  // Generic first, then the specific routes; Playwright tries the last one first.
  await context.route("**/api/**", (route) => route.fulfill(json({ error: "not_found" }, 404)));

  await context.route(/\/api\/analyze\/active(\?.*)?$/, (route) => {
    backend.activeRequests.push({ userId: identity.id, at: Date.now() });
    return route.fulfill(json({ jobs: backend.activePayload(identity) }));
  });

  await context.route(/\/api\/analyze\/history(\?.*)?$/, (route) => route.fulfill(json({
    jobs: backend.historyPayload(),
    degraded: false,
    nextCursor: null,
  })));

  await context.route(/\/api\/analyze\/upload-url$/, (route) => {
    if (route.request().method() !== "POST") return route.fulfill(json({ error: "Method not allowed" }, 405));
    let body = {};
    try {
      body = route.request().postDataJSON() || {};
    } catch {
      body = {};
    }
    const videoId = crypto.randomUUID();
    const jobId = crypto.randomUUID();
    const filename = body.filename || "uploaded_video.mp4";
    return route.fulfill(json({
      uploadUrl: `/e2e-upload/${videoId}`,
      jobId,
      videoId,
      filename,
      path: `uploads/${videoId}/${filename}`,
      contentType: body.contentType || "video/mp4",
    }));
  });

  await context.route("**/e2e-upload/**", (route) => route.fulfill({ status: 200, body: "" }));

  await context.route(/\/api\/analyze$/, (route) => {
    if (route.request().method() !== "POST") return route.fulfill(json({ error: "Method not allowed" }, 405));
    const parsed = parseRequest(route.request());
    let body = parsed.json || {};
    const filename = body.filename || parsed.filename;
    if (!filename) return route.fulfill(json({ error: "No video file provided" }, 400));

    const allowDuplicate = body.allowDuplicate === true || parsed.allowDuplicate === true;
    const duplicate = allowDuplicate ? null : backend.findActiveByFilename(filename);
    if (duplicate) {
      return route.fulfill(json({
        error: "duplicate_running",
        jobId: duplicate.jobId,
        startedBy: duplicate.createdBy.email,
        filename: displayFilename(duplicate.filename),
      }, 409));
    }

    const job = backend.createJob({
      filename,
      platforms: body.platforms ?? parsed.platforms,
      user: identity,
      jobId: body.jobId || null,
      videoId: body.videoId || null,
    });
    const storagePath = body.storagePath || `uploads/${job.videoId}/${filename}`;
    return route.fulfill(json({
      success: true,
      jobId: job.jobId,
      videoId: job.videoId,
      filename: job.filename,
      storagePath,
      platforms: job.targetPlatforms,
      status: job.status,
    }));
  });

  await context.route(/\/api\/analyze\/([^/]+)\/status(\?.*)?$/, (route) => {
    const jobId = decodeURIComponent(new URL(route.request().url()).pathname.split("/")[3]);
    const job = backend.jobs.get(jobId);
    if (!job) return route.fulfill(json({ error: "Job not found" }, 404));
    return route.fulfill(json({
      jobId: job.jobId,
      videoId: job.videoId,
      status: job.status,
      currentStage: job.currentStage,
      progressPct: job.progressPct,
      createdAt: job.createdAt,
      onDemandWorker: false,
      startedAt: job.startedAt,
      completedAt: job.completedAt,
      heartbeatAt: job.heartbeatAt,
      error: job.error,
      targetPlatforms: job.targetPlatforms,
    }));
  });

  await context.route(/\/api\/analyze\/([^/]+)\/report\/pdf(\?.*)?$/, (route) => route.fulfill(json({
    pdfAvailable: false,
    error: "PDF not generated",
  })));

  await context.route(/\/api\/analyze\/([^/]+)\/report(\?.*)?$/, (route) => {
    const jobId = decodeURIComponent(new URL(route.request().url()).pathname.split("/")[3]);
    const job = backend.jobs.get(jobId);
    if (!job) return route.fulfill(json({ error: "Job not found" }, 404));
    if (job.status !== "completed") {
      return route.fulfill(json({
        error: `Job is not completed yet (status: ${job.status})`,
        status: job.status,
        jobId: job.jobId,
      }, 400));
    }
    return route.fulfill(json(reportPayload(job)));
  });

  await context.route(/\/api\/analyze\/([^/]+)\/cancel$/, (route) => {
    const jobId = decodeURIComponent(new URL(route.request().url()).pathname.split("/")[3]);
    const job = backend.jobs.get(jobId);
    if (!job) return route.fulfill(json({ error: "Analysis job not found" }, 404));
    if (ACTIVE.has(job.status)) {
      backend.cancel(jobId);
      return route.fulfill(json({ success: true, status: "cancelled" }));
    }
    if (job.status === "cancelled") {
      return route.fulfill(json({ success: true, status: "cancelled", alreadyCancelled: true }));
    }
    return route.fulfill(json({
      error: `Analysis is already ${job.status}`,
      status: job.status,
    }, 409));
  });

  await context.route(/\/api\/settings\/qc-ai-findings(\?.*)?$/, (route) => route.fulfill(json({
    state: "off",
  })));

  await context.route(/\/api\/health(\/detail)?(\?.*)?$/, (route) => route.fulfill(json({
    status: "ok",
    worker: "online",
    heartbeatFreshness: "fresh",
    onDemandWorker: false,
    workerKind: "fly",
    busy: false,
    checks: {},
  })));

  await context.route(/\/api\/prediction\/checkpoints(\?.*)?$/, (route) => route.fulfill(json({
    success: true,
    checkpoints: [],
  })));
}

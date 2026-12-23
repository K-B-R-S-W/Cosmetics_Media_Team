// Versions of one video: the original upload (V1) and its fixed re-uploads (V2, V3...).
//
// videos.root_video_id points every fixed version at the original; it is null on the
// original. The version NUMBER is never stored: it is the position among the family's
// saved reports, so a failed or stopped re-check never uses up a number.
import { ACTIVE_JOB_STATUSES, displayFilename } from "./activeJobs.js";
import { normalizeOptionalChecks } from "./optionalChecks.js";

export function rootVideoId(video) {
  return video?.root_video_id || video?.id || null;
}

function oldestFirst(a, b) {
  const byDate = String(a.created_at || "").localeCompare(String(b.created_at || ""));
  return byDate !== 0 ? byDate : String(a.id || "").localeCompare(String(b.id || ""));
}

/**
 * The saved versions of each family, oldest first.
 * `reports`: [{ id, job_id, video_id, created_at, ... }]; `videos`: [{ id, root_video_id }].
 * One analysis run is one version, even if its report row was written twice.
 */
export function groupVersions(reports, videos) {
  const rootOf = new Map((videos || []).map((video) => [String(video.id), String(rootVideoId(video))]));
  const families = new Map();
  for (const report of [...(reports || [])].sort(oldestFirst)) {
    const videoId = String(report.video_id || "");
    const root = rootOf.get(videoId) || videoId;
    const list = families.get(root) || [];
    const again = list.findIndex((row) => report.job_id && row.job_id === report.job_id);
    if (again >= 0) list[again] = report;
    else list.push(report);
    families.set(root, list);
  }
  return families;
}

/**
 * One row per video: keep a page row only when it is its family's newest report.
 *
 * `rows` is one page of reports, `family` = { reports, videos } holds every report and
 * video of the families on it. A row with no fixed version is returned untouched, so
 * two unrelated analyses, or two old runs of one upload, are never merged.
 */
export function collapseToLatest(rows, family) {
  const videos = family?.videos || [];
  const roots = new Set(videos.filter((video) => video.root_video_id).map((video) => String(video.root_video_id)));
  if (roots.size === 0) return rows;
  const rootOf = new Map(videos.map((video) => [String(video.id), String(rootVideoId(video))]));
  const names = new Map(videos.map((video) => [String(video.id), video.filename]));
  const versions = groupVersions(family.reports, videos);
  const kept = [];
  for (const row of rows) {
    const root = rootOf.get(String(row.video_id));
    const list = root && roots.has(root) ? versions.get(root) || [] : [];
    if (list.length === 0) {
      kept.push(row);
      continue;
    }
    if (list[list.length - 1].id !== row.id) continue;
    kept.push({ ...row, version: list.length, original_filename: names.get(root) || null });
  }
  return kept;
}

/** Load the families of one page of reports. Null when the lookup is not possible. */
export async function loadFamilies(supabase, rows) {
  const ids = [...new Set((rows || []).map((row) => row.video_id).filter(Boolean))];
  if (ids.length === 0) return null;
  const own = await supabase.from("videos").select("id, root_video_id, filename").in("id", ids);
  if (own.error) return null;
  const roots = [...new Set((own.data || []).map(rootVideoId))];
  if (roots.length === 0) return null;
  const fixed = await supabase
    .from("videos").select("id, root_video_id, filename").in("root_video_id", roots);
  if (fixed.error) return null;
  if (!fixed.data?.length) return { videos: own.data, reports: [] };
  const missing = roots.filter((id) => !own.data.some((video) => video.id === id));
  const originals = missing.length
    ? await supabase.from("videos").select("id, root_video_id, filename").in("id", missing)
    : { data: [] };
  if (originals.error) return null;
  const videos = [...new Map(
    [...own.data, ...fixed.data, ...(originals.data || [])].map((video) => [video.id, video]),
  ).values()];
  const familyRoots = new Set(fixed.data.map((video) => video.root_video_id));
  const members = videos.filter((video) => familyRoots.has(rootVideoId(video))).map((video) => video.id);
  const reports = await supabase
    .from("reports").select("id, job_id, video_id, created_at").in("video_id", members);
  if (reports.error) return null;
  return { videos, reports: reports.data || [] };
}

/** `rows` with one row per video; unchanged when the families cannot be read. */
export async function withLatestVersions(supabase, rows) {
  try {
    const family = await loadFamilies(supabase, rows);
    return family ? collapseToLatest(rows, family) : rows;
  } catch (error) {
    console.warn(`video versions lookup failed: ${error.message}`);
    return rows;
  }
}

const REPORT_COLUMNS =
  "id, job_id, video_id, verdict, status, must_fix_count, recommended_count, created_at";

/**
 * Everything the server needs about one report's family.
 * Returns null when the job has no saved report.
 * { root, versions: [{ version, jobId, videoId, verdict, ... , fileSize }], latest }
 */
export async function loadVersionChain(supabase, jobId) {
  const jobRes = await supabase
    .from("analysis_jobs").select("id, video_id").eq("id", jobId).maybeSingle();
  if (jobRes.error) throw new Error(`job lookup failed (${jobRes.error.code || "unknown"})`);
  if (!jobRes.data?.video_id) return null;
  const columns = "id, root_video_id, filename, file_size_bytes";
  const videoRes = await supabase
    .from("videos").select(columns).eq("id", jobRes.data.video_id).maybeSingle();
  if (videoRes.error) throw new Error(`video lookup failed (${videoRes.error.code || "unknown"})`);
  if (!videoRes.data) return null;
  const rootId = rootVideoId(videoRes.data);
  const familyRes = await supabase
    .from("videos").select(columns).or(`id.eq.${rootId},root_video_id.eq.${rootId}`);
  if (familyRes.error) throw new Error(`versions lookup failed (${familyRes.error.code || "unknown"})`);
  const videos = familyRes.data || [];
  const reportsRes = await supabase
    .from("reports").select(REPORT_COLUMNS).in("video_id", videos.map((video) => video.id));
  if (reportsRes.error) throw new Error(`reports lookup failed (${reportsRes.error.code || "unknown"})`);
  const byId = new Map(videos.map((video) => [video.id, video]));
  const list = groupVersions(reportsRes.data, videos).get(String(rootId)) || [];
  const versions = list.map((report, index) => ({
    version: index + 1,
    jobId: report.job_id,
    videoId: report.video_id,
    verdict: report.verdict,
    status: report.status,
    mustFixCount: report.must_fix_count || 0,
    recommendedCount: report.recommended_count || 0,
    createdAt: report.created_at,
    fileSize: Number(byId.get(report.video_id)?.file_size_bytes) || 0,
  }));
  if (versions.length === 0) return null;
  return {
    rootId,
    filename: byId.get(rootId)?.filename || videoRes.data.filename,
    videoIds: videos.map((video) => video.id),
    versions,
    latest: versions[versions.length - 1],
  };
}

/** Only a report that still lists something to fix or check gets a fixed version. */
export function canRecheck(verdict) {
  return ["NEEDS_FIXES", "STRATEGIC_REVIEW"].includes(String(verdict || "").toUpperCase());
}

/** The stored SHA-256 of each version's file, by video id. Missing when never measured. */
async function loadFileHashes(supabase, videoIds) {
  const { data, error } = await supabase
    .from("content_features")
    .select("post_id, content_sha256")
    .eq("post_type", "analyzed_video")
    .in("post_id", videoIds);
  if (error) throw new Error(`file hash lookup failed (${error.code || "unknown"})`);
  return new Map((data || []).filter((row) => row.content_sha256).map((row) => [String(row.post_id), row.content_sha256]));
}

/** The queued or running analysis of any version of this video, or null. */
async function findActiveVersion(supabase, videoIds) {
  const { data, error } = await supabase
    .from("analysis_jobs")
    .select("id, status, created_by_email, videos(filename)")
    .in("status", ACTIVE_JOB_STATUSES)
    .in("video_id", videoIds)
    .limit(1);
  if (error) throw new Error(`running check failed (${error.code || "unknown"})`);
  return data?.[0] || null;
}

function runningPayload(job) {
  return { jobId: job.id, startedBy: String(job.created_by_email || "").trim() || "unknown" };
}

/** What the "Upload fixed version" popup shows. Null when the job has no saved report. */
export async function loadRecheckInfo(supabase, jobId) {
  const chain = await loadVersionChain(supabase, jobId);
  if (!chain) return null;
  const [hashes, active, jobRes, factsRes] = await Promise.all([
    loadFileHashes(supabase, chain.videoIds),
    findActiveVersion(supabase, chain.videoIds),
    supabase.from("analysis_jobs").select("options").eq("id", chain.latest.jobId).maybeSingle(),
    supabase
      .from("reports")
      .select("duration:full_report_json->artifacts->preprocessor->duration_sec, resolution:full_report_json->artifacts->quality->resolution")
      .eq("job_id", chain.latest.jobId)
      .order("created_at", { ascending: false })
      .limit(1),
  ]);
  if (jobRes.error) throw new Error(`job options lookup failed (${jobRes.error.code || "unknown"})`);
  const facts = factsRes.data?.[0] || {}; // only used for the "different video?" hint
  return {
    filename: displayFilename(chain.filename),
    latestJobId: chain.latest.jobId,
    baseVersion: chain.latest.version,
    nextVersion: chain.latest.version + 1,
    canRecheck: canRecheck(chain.latest.verdict),
    mustFixCount: chain.latest.mustFixCount,
    recommendedCount: chain.latest.recommendedCount,
    optionalChecks: normalizeOptionalChecks(jobRes.data?.options?.optional_checks) || [],
    durationSec: Number(facts.duration) || null,
    width: Number(facts.resolution?.width) || null,
    height: Number(facts.resolution?.height) || null,
    files: chain.versions
      .filter((row) => row.fileSize > 0)
      .map((row) => ({ version: row.version, size: row.fileSize, sha256: hashes.get(row.videoId) || null })),
    running: active ? runningPayload(active) : null,
  };
}

export const IDENTICAL_FILE_MESSAGE =
  "This is exactly the same file as an earlier version. Export the fixed video and upload that file.";

/**
 * Decide whether a fixed version may be queued. The server works everything out from
 * the report's job id; nothing about the family is taken from the browser.
 * Returns { status, body } to refuse, or { link, options } to go on.
 */
export async function resolveRecheck(supabase, { jobId, fileSize, fileSha256 }) {
  const chain = await loadVersionChain(supabase, jobId);
  if (!chain) return { status: 404, body: { error: "The original report was not found." } };
  const active = await findActiveVersion(supabase, chain.videoIds);
  if (active) {
    return { status: 409, body: { error: "recheck_running", filename: displayFilename(chain.filename), ...runningPayload(active) } };
  }
  if (!canRecheck(chain.latest.verdict)) {
    return { status: 409, body: { error: "The latest version of this video has nothing left to fix." } };
  }
  const sameSize = chain.versions.filter((row) => row.fileSize > 0 && row.fileSize === fileSize);
  if (sameSize.length > 0) {
    const hashes = await loadFileHashes(supabase, sameSize.map((row) => row.videoId));
    if (hashes.size > 0 && !fileSha256) {
      return { status: 400, body: { error: "fileSha256 is required for a file of this size" } };
    }
    if ([...hashes.values()].includes(fileSha256)) {
      return { status: 409, body: { error: IDENTICAL_FILE_MESSAGE } };
    }
  }
  const { data, error } = await supabase
    .from("analysis_jobs").select("options").eq("id", chain.latest.jobId).maybeSingle();
  if (error) throw new Error(`job options lookup failed (${error.code || "unknown"})`);
  return {
    link: { root_video_id: chain.rootId, previous_job_id: chain.latest.jobId },
    options: data?.options ?? null,
  };
}

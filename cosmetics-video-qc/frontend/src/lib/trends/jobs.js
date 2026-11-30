/**
 * Background delivery for the Shortlist video download.
 *
 * A `trends_video_save` job is a row in the deployed worker's own queue, so it is
 * only enqueued once the worker knows the type. Until then the module refuses
 * quietly and the API reports "queued but not started" rather than writing a row
 * the old worker would misread. This is checked in one place so the routes stay
 * simple.
 */
import { VIDEO_PREFIX } from "./constants.js";

export const TRENDS_VIDEO_JOB_TYPE = "trends_video_save";
export const TRENDS_SCAN_JOB_TYPE = "trends_scan";

/**
 * Whether this deployment's worker has the Trends run types. It is an env flag so
 * the same code can run before and after the Fly redeploy without a code change.
 */
export function trendsWorkerEnabled(env = process.env) {
  return String(env.TRENDS_WORKER_ENABLED || "").toLowerCase() === "true";
}

/** Object key for a saved video. Guarded so a bad id cannot escape the prefix. */
export function safeVideoKey(videoId) {
  const id = String(videoId || "").replace(/[^0-9A-Za-z_-]/g, "");
  if (!id) return null;
  return `${VIDEO_PREFIX}${id}.mp4`;
}

// The checks the "Upload fixed version" popup makes in the browser, before any upload.

const EXTENSIONS = [".mp4", ".mov"];
const TYPES = ["video/mp4", "video/quicktime"];
const META_TIMEOUT_MS = 8000;
// A fix may trim or add a few seconds; a quarter of the video is another edit.
const MAX_DURATION_DIFF_SEC = 5;
const MAX_DURATION_DIFF_SHARE = 0.25;
const MAX_SHAPE_DIFF = 0.05;

/** A message when the file cannot be analysed, else null. Same rules as the main upload. */
export function fileProblem(file, maxUploadMb) {
  const name = String(file?.name || "");
  const extension = name.slice(name.lastIndexOf(".")).toLowerCase();
  if (!TYPES.includes(file?.type) && !EXTENSIONS.includes(extension)) {
    return "Invalid file format. Only MP4 and MOV video files are supported.";
  }
  if (file.size === 0) return "This file is empty.";
  if (file.size > maxUploadMb * 1024 * 1024) return `This file is larger than ${maxUploadMb} MB.`;
  return null;
}

export async function sha256Hex(file) {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Hash the file only when an earlier version has exactly its size (a different size is
 * always a different file). Returns { sha256, sameAs }: sameAs is that version's number.
 */
export async function compareWithVersions(file, files) {
  const sameSize = (files || []).filter((row) => row.sha256 && row.size === file.size);
  if (sameSize.length === 0) return { sha256: null, sameAs: null };
  const sha256 = await sha256Hex(file);
  return { sha256, sameAs: sameSize.find((row) => row.sha256 === sha256)?.version ?? null };
}

/** { durationSec, width, height }, or null when this browser cannot read the video. */
export function readVideoMeta(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    let timer = null;
    const finish = (value) => {
      clearTimeout(timer);
      video.removeAttribute("src");
      URL.revokeObjectURL(url);
      resolve(value);
    };
    timer = setTimeout(() => finish(null), META_TIMEOUT_MS);
    video.preload = "metadata";
    video.muted = true;
    video.onloadedmetadata = () => finish({
      durationSec: Number.isFinite(video.duration) ? video.duration : null,
      width: video.videoWidth || null,
      height: video.videoHeight || null,
    });
    video.onerror = () => finish(null);
    video.src = url;
  });
}

const seconds = (value) => `${Math.round(value)} s`;

/** Why the file looks like another video, or null. Only a hint: the user may continue. */
export function differenceWarning(info, meta) {
  if (!meta) return null;
  const reasons = [];
  if (info?.durationSec && meta.durationSec) {
    const diff = Math.abs(info.durationSec - meta.durationSec);
    if (diff > MAX_DURATION_DIFF_SEC && diff > info.durationSec * MAX_DURATION_DIFF_SHARE) {
      reasons.push(`it is ${seconds(meta.durationSec)} long and version ${info.baseVersion} is ${seconds(info.durationSec)}`);
    }
  }
  if (info?.width && info?.height && meta.width && meta.height) {
    const [before, now] = [info.width / info.height, meta.width / meta.height];
    if (Math.abs(before - now) > before * MAX_SHAPE_DIFF) {
      reasons.push(`its shape is ${meta.width}x${meta.height} and version ${info.baseVersion} is ${info.width}x${info.height}`);
    }
  }
  return reasons.length ? `This may be a different video: ${reasons.join(", and ")}.` : null;
}

import policy from "../../../shared/prediction_checkpoint_policy.json" with { type: "json" };

export const CHECKPOINT_POLICY = policy;
export const CHECKPOINTS = policy.checkpoints;
export const CHECKPOINT_NAMES = CHECKPOINTS.map((cp) => cp.name);
export const MAX_ATTEMPTS = Number(policy.max_attempts);
export const RETRY_DELAYS_SECONDS = policy.retry_delays_seconds.map((s) => Number(s));
export const CATCH_UP_MAX_ATTEMPTS = Number(policy.catch_up_max_attempts);
export const SUPPORTED_PLATFORMS = new Set(policy.supported_platforms);
export const UNSUPPORTED_PLATFORMS = new Set(policy.unsupported_platforms);

// PLATFORM_ALLOWED_HOSTS is the same list as backend/scrapers/single_post.py
// _PLATFORM_ALLOWED_HOSTS (a parity test keeps them equal).
export const PLATFORM_ALLOWED_HOSTS = {
  tiktok: ["tiktok.com"],
  instagram: ["instagram.com", "instagr.am"],
  facebook: ["facebook.com", "fb.watch", "fb.com"],
  youtube: ["youtube.com", "youtu.be"],
};

const PLATFORM_ALIASES = {
  tiktok: "tiktok",
  tt: "tiktok",
  instagram: "instagram",
  ig: "instagram",
  instagram_reels: "instagram",
  instagram_reel: "instagram",
  facebook: "facebook",
  fb: "facebook",
  facebook_reels: "facebook",
  facebook_reel: "facebook",
  youtube: "youtube",
  yt: "youtube",
  youtube_shorts: "youtube",
  youtube_short: "youtube",
};

export function canonicalCheckpointPlatform(platform) {
  if (typeof platform !== "string") return null;
  const key = platform.trim().toLowerCase();
  if (!key) return null;
  return PLATFORM_ALIASES[key] || null;
}

export function isSupportedPlatform(platform) {
  const canonical = canonicalCheckpointPlatform(platform);
  return Boolean(canonical && SUPPORTED_PLATFORMS.has(canonical));
}

export function isUrlHostMatchingPlatform(parsedUrl, platform) {
  const canonical = canonicalCheckpointPlatform(platform);
  if (!canonical) return false;
  const allowed = PLATFORM_ALLOWED_HOSTS[canonical];
  if (!allowed || !allowed.length) return false;
  const host = String(parsedUrl?.hostname || "").trim().toLowerCase();
  if (!host) return false;
  return allowed.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

export function retryDelaySeconds(attempts) {
  const n = Number(attempts);
  if (!Number.isInteger(n) || n < 1 || n >= MAX_ATTEMPTS) return null;
  const idx = n - 1;
  return idx < RETRY_DELAYS_SECONDS.length ? RETRY_DELAYS_SECONDS[idx] : null;
}

export function computeCheckpointWindows(publishedAt) {
  const anchorMs = publishedAt instanceof Date ? publishedAt.getTime() : Date.parse(String(publishedAt));
  if (!Number.isFinite(anchorMs)) {
    throw new Error(`Invalid publishedAt timestamp: ${publishedAt}`);
  }
  const HOUR_MS = 3600 * 1000;
  return CHECKPOINTS.map((cp) => ({
    checkpoint: cp.name,
    due_at: new Date(anchorMs + Number(cp.due_hours) * HOUR_MS).toISOString(),
    grace_ends_at: new Date(anchorMs + Number(cp.grace_end_hours) * HOUR_MS).toISOString(),
    late_ends_at: new Date(anchorMs + Number(cp.late_end_hours) * HOUR_MS).toISOString(),
  }));
}

export function buildCheckpointJobSpecs(publishedAt, platform) {
  const status = isSupportedPlatform(platform) ? "pending" : "unsupported";
  return computeCheckpointWindows(publishedAt).map((w) => ({
    ...w,
    status,
  }));
}

const TIKTOK_POST_PATH = /^\/(?:@[^/]+\/)?(?:video|photo)\/\d+|^\/t\/[A-Za-z0-9]+|^\/embed\/v2\/\d+/;
const INSTAGRAM_POST_PATH = /\/(?:p|reel|reels|tv)\/[A-Za-z0-9_-]+/;
const FACEBOOK_POST_PATH = /\/(?:reel|reels|videos?)\/\d+|^\/share\/[rvp]\/[A-Za-z0-9_-]+/;
const YOUTUBE_VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

function youtubeVideoId(parsedUrl) {
  const host = String(parsedUrl.hostname || "").toLowerCase();
  const path = parsedUrl.pathname || "";
  if (host.includes("youtu.be")) return path.replace(/^\/+|\/+$/g, "");
  if (host.includes("youtube.com")) {
    for (const marker of ["/shorts/", "/live/", "/embed/"]) {
      if (path.includes(marker)) {
        const parts = path.split(marker);
        return parts[parts.length - 1].split("/")[0];
      }
    }
    return parsedUrl.searchParams.get("v") || null;
  }
  return null;
}

const POST_NAMES = {
  tiktok: "TikTok video",
  instagram: "Instagram post or reel",
  facebook: "Facebook reel or video",
  youtube: "YouTube video or Short",
};

// Why `parsedUrl` is not a link to ONE post on the platform, or null when it is. The host check
// alone accepted channel, profile and home pages, which can never return a post's views.
// Mirrors backend/scrapers/single_post.py post_url_problem (parity-tested).
export function postUrlProblem(parsedUrl, platform) {
  const canonical = canonicalCheckpointPlatform(platform);
  if (!canonical || !parsedUrl) return "Unrecognised platform or link.";
  const host = String(parsedUrl.hostname || "").toLowerCase();
  const path = parsedUrl.pathname || "";
  let ok = false;
  if (canonical === "tiktok") {
    ok = host === "vm.tiktok.com" || host === "vt.tiktok.com"
      ? path.replace(/^\/+|\/+$/g, "").length > 0
      : TIKTOK_POST_PATH.test(path);
  } else if (canonical === "instagram") {
    ok = INSTAGRAM_POST_PATH.test(path);
  } else if (canonical === "facebook") {
    if (host === "fb.watch") ok = path.replace(/^\/+|\/+$/g, "").length > 0;
    else if (path.replace(/\/+$/, "") === "/watch") ok = /^\d+$/.test(parsedUrl.searchParams.get("v") || "");
    else ok = FACEBOOK_POST_PATH.test(path);
  } else if (canonical === "youtube") {
    ok = YOUTUBE_VIDEO_ID.test(youtubeVideoId(parsedUrl) || "");
  }
  if (ok) return null;
  return `Paste the link to one specific ${POST_NAMES[canonical] || "post"}, not a profile, page or channel.`;
}

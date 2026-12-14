/**
 * Trends constants.
 *
 * This file MUST stay byte-for-byte consistent in meaning with
 * backend/trends/constants.py, which is the authority for the scan defaults.
 * tests/trendsConstants.test.mjs reads both files and fails on any drift.
 */

export const TRENDS_TAB_LATEST = "latest";
export const TRENDS_TAB_MUSIC = "music";
export const TRENDS_TAB_SHORTLIST = "shortlist";

/** The two lists inside the Shortlist tab. */
export const SHORTLIST_KIND_REELS = "reels";
export const SHORTLIST_KIND_MUSIC = "music";

// --- Latest Music (mirrors backend/trends/constants.py; tests/trendsMusic.test.mjs) ---
export const MUSIC_STALE_HOURS = 12;
// Opening Latest Music refreshes the sounds unless the last refresh was this recent.
export const MUSIC_AUTO_REFRESH_MINUTES = 10;
export const MUSIC_STATUS_NEW = "new";
export const MUSIC_STATUS_SHORTLISTED = "shortlisted";
/** Region keys the chart covers; "Global" is the US list in YouTube's API, so it is USA. */
export const MUSIC_REGIONS = [
  { id: "lk", label: "Sri Lanka" },
  { id: "us", label: "USA" },
];
// A clip is at most this long (seconds); mirrors MUSIC_MAX_CLIP_SEC in trends/constants.py.
export const MUSIC_MAX_CLIP_SEC = 60;
// How the team plans to use a sound; mirrors MUSIC_SOUND_TYPES in trends/constants.py.
export const MUSIC_SOUND_TYPES = [
  { id: "background", label: "Background" },
  { id: "start", label: "Start" },
  { id: "end", label: "End" },
];
export const MUSIC_SOURCE_CHART = "chart";
export const MUSIC_SOURCE_REELS = "reels";

export const DEFAULT_RESULTS_PER_SEED = 15;
export const DEFAULT_RESULTS_CAP = 120;
export const DEFAULT_SPEND_CAP_USD = 1.0;
export const DEFAULT_COST_PER_RESULT_USD = 0.006;

// Matches the actor's PAST_MONTH search window. The grid exposes 7 / 14 / 30.
export const DEFAULT_WINDOW_DAYS = 30;
export const DEFAULT_MIN_VIEWS = 5000;

/** The age filter the Latest tab offers, in days. */
export const AGE_OPTIONS = [
  { days: 7, label: "Last 7 days" },
  { days: 14, label: "Last 14 days" },
  { days: 30, label: "Last 30 days" },
];

/**
 * Facebook search is not date-sorted, so its reels are months old: its own age choices,
 * defaulting to a year. Every other platform keeps the 7 / 14 / 30 day control.
 */
export const FACEBOOK_AGE_OPTIONS = [
  { days: 30, label: "Last 30 days" },
  { days: 90, label: "Last 3 months" },
  { days: 365, label: "Last year" },
];
export function ageOptionsFor(platform) {
  return platform === "facebook" ? FACEBOOK_AGE_OPTIONS : AGE_OPTIONS;
}
export function defaultAgeFor(platform) {
  return platform === "facebook" ? 365 : 30;
}

export const COVER_PREFIX = "trends/covers/";
export const VIDEO_PREFIX = "trends/videos/";

export const SHORTLIST_WINDOW_DAYS = 30;
export const PLAY_RESET_DAYS = 30;
export const HARD_CAP_DAYS = 60;

/**
 * Where each scan phase sits on the progress bar. The ONE mapping, mirrored from
 * backend/trends/constants.py; tests/trendsConstants.test.mjs reads both files and
 * fails on any drift.
 *
 * TWO bands move on real numbers:
 *   collecting  items/expected scaled onto 0..80 and capped
 *   saving      saved/total mapped across 90..100, so the bar keeps moving instead
 *               of freezing at 90 for the whole save
 * Every other phase is a fixed value. A phase with no number at all (`starting`, or
 * `collecting` before a count arrives) is an INDETERMINATE bar, never a fake 0%.
 */
export const PROGRESS_COLLECTING_CEILING = 80;
export const PROGRESS_SCORING_PERCENT = 80;
export const PROGRESS_SAVING_PERCENT = 90;
export const PROGRESS_DONE_PERCENT = 100;

/** How often the banner asks for the live scan's progress. */
export const SCAN_PROGRESS_POLL_MS = 3000;

/**
 * The worker's process-level hard deadline for ONE Trends job, mirrored from
 * backend/trends/constants.py SCAN_HARD_TIMEOUT_SEC.
 *
 * It lives HERE (a dependency-free module) rather than in items.js because the
 * progress card is a CLIENT module: importing items.js would pull the server-only
 * queue/wakeWorker chain (node:child_process, fs) into the browser bundle.
 *
 * 240 s is the ONE hard ceiling. The other budgets are derived against it:
 * collect up to 150 s, dataset read 20 s, save until 210 s from scan start, and
 * the last 30 s are the close-out margin.
 */
export const SCAN_HARD_TIMEOUT_SEC = 240;
export const SCAN_HARD_TIMEOUT_MS = SCAN_HARD_TIMEOUT_SEC * 1000;

/** The actor run deadline: collection gives up and keeps what it has at 150 s. */
export const TRENDS_RUN_DEADLINE_SEC = 150;

/** The final (or partial-after-deadline) dataset read gets 20 s. */
export const TRENDS_DATASET_DEADLINE_SEC = 20;

/**
 * The worker's cooperative saving budget, measured from SCAN START. It is below
 * SCAN_HARD_TIMEOUT_SEC so a normal scan is never SIGKILLed mid-save; the page uses
 * it with the hard timeout to explain a stuck worker.
 */
export const SAVING_BUDGET_SEC = 210;

/** The explicit close-out margin: 240 - 210 = 30 s. */
export const SCAN_POST_COLLECT_MARGIN_SEC = SCAN_HARD_TIMEOUT_SEC - SAVING_BUDGET_SEC;

/** The bounded cover-download pool used by the saving phase. */
export const COVER_POOL_WORKERS = 6;

/**
 * Saving is pipelined in chunks of this size (fetch a chunk's covers, write the
 * chunk, report progress). Mirrored from the backend; the page does not act on it,
 * but keeping it here means a drift is a parity-test failure rather than a surprise
 * in the saving cadence.
 */
export const SAVE_BATCH_SIZE = 12;

export const TRENDS_VIDEO_PREFIX = "trends/videos/";

/**
 * Sort keys the grid offers. The keys are the stored column names and never change;
 * only the labels read as plain wording, because "Outlier" made the team ask "what
 * is 0.1x outlier?". `trend_score` is the default: relevance x (velocity, size,
 * recency, reach). `velocity_views` is "Rising" (views gained since the last scan).
 */
export const SORT_KEYS = ["trend_score", "velocity_views", "outlier", "views", "share_rate"];
export const DEFAULT_SORT = "trend_score";
export const SORT_LABELS = {
  trend_score: "Trend score (best first)",
  velocity_views: "Rising (views gained)",
  outlier: "Reach (views vs followers)",
  views: "Views",
  share_rate: "Share rate",
};

/**
 * Platforms and regions, mirrored from backend/trends/constants.py (parity test).
 * TikTok, Instagram and Facebook run through Apify; YouTube through its Data API.
 */
export const PLATFORMS = ["tiktok", "youtube", "instagram", "facebook"];
export const SCANNABLE_PLATFORMS = ["tiktok", "youtube", "instagram", "facebook"];
export const DEFAULT_PLATFORM = "tiktok";
export const PLATFORM_LABELS = {
  tiktok: "TikTok",
  youtube: "YouTube",
  instagram: "Instagram",
  facebook: "Facebook",
};
export const REGIONS = ["global", "lk", "both"];
export const DEFAULT_REGION = "global";
export const REGION_LABELS = {
  global: "Global",
  lk: "Sri Lanka",
  both: "Global + Sri Lanka",
};
/** The grid's region filter: Both shows everything. */
export const REGION_FILTERS = [
  { id: "both", label: "Both" },
  { id: "global", label: "Global" },
  { id: "lk", label: "Sri Lanka" },
];
export const REGION_TAG_LK = "lk";
export const REGION_TAG_GLOBAL = "global";

/** Non-TikTok video ids are stored as "<platform>:<id>". */
export const VIDEO_ID_SEPARATOR = ":";

/** Below this a reel is flagged low-relevance (hidden behind a toggle, never dropped). */
export const LOW_RELEVANCE_THRESHOLD = 0.25;

/** trend_score weights, mirrored from backend/trends/constants.py (parity test). */
export const TREND_WEIGHT_VELOCITY = 0.4;
export const TREND_WEIGHT_SIZE = 0.25;
export const TREND_WEIGHT_RECENCY = 0.2;
export const TREND_WEIGHT_REACH = 0.15;
/** Engagement (likes + comments + shares) that scores a full size term when views are unknown. */
export const TREND_ENGAGEMENT_FULL = 200000;

/** Seed kinds per platform. (term, kind) is unique, so kind tells platforms apart. */
export const SEED_KINDS_BY_PLATFORM = {
  tiktok: ["search"],
  youtube: ["youtube_search", "youtube_chart"],
  instagram: ["instagram_search"],
  facebook: ["facebook_search"],
};

/**
 * Apify cost per result, used for the confirm dialog's estimate only (the run records
 * the real cost). Mirrored from backend/trends/constants.py (parity test).
 */
export const PLATFORM_COST_PER_RESULT_USD = {
  instagram: 0.00065,
  facebook: 0.006,
};
/** Results asked for per source on each Apify-run social platform. */
export const PLATFORM_RESULTS_PER_SEED = { tiktok: 20, instagram: 40, facebook: 10 };
/** The most results one scan asks for, per platform (mirrors the Python caps). */
export const PLATFORM_RESULTS_CAP = { tiktok: 160, instagram: 240 };
/** Facebook search is not date-sorted, so its scan keeps reels up to a year old. */
export const FACEBOOK_WINDOW_DAYS = 365;
/** A reel with no view count must show this much engagement to be kept. */
export const MIN_ENGAGEMENT = 300;

/** The grid's language filter. `all` means no language condition. */
export const LANGUAGE_OPTIONS = [
  { id: "all", label: "All languages" },
  { id: "si", label: "Sinhala" },
  { id: "en", label: "English" },
];

/** The shortlist format tag. These strings are stored in trend_items.format_tag. */
export const FORMAT_TAGS = [
  { id: "store_skit", label: "Store skit" },
  { id: "meme_cut", label: "Meme-cut" },
  { id: "before_after", label: "Before/after" },
  { id: "other", label: "Other" },
];

export const FORMAT_TAG_LABELS = Object.fromEntries(
  FORMAT_TAGS.map((tag) => [tag.id, tag.label]),
);

/** Every video_status the Shortlist card can show. */
export const VIDEO_STATUS = {
  NONE: "none",
  // YouTube reels are played from the platform's own embed: nothing is downloaded.
  EMBED: "embed",
  // A Facebook save that could not download: the card links out instead.
  LINK: "link",
  SAVING: "saving",
  SAVED: "saved",
  FAILED: "failed",
  EXPIRED: "expired",
};

/** The label used by the confirm dialog; the run records the real Apify cost. */
export function estimatedScanCost(results, perResult = DEFAULT_COST_PER_RESULT_USD) {
  const count = Number(results);
  const price = Number(perResult);
  if (!Number.isFinite(count) || !Number.isFinite(price) || count <= 0 || price <= 0) {
    return 0;
  }
  return Math.round(count * price * 10000) / 10000;
}

/** Dollars per result for a platform's scan estimate: YouTube is free, TikTok uses the default. */
export function platformCostPerResult(platform) {
  if (platform === "youtube") return 0;
  return PLATFORM_COST_PER_RESULT_USD[platform] ?? DEFAULT_COST_PER_RESULT_USD;
}

/** The most results one scan of a platform asks for. */
export function platformResultsCap(platform) {
  return PLATFORM_RESULTS_CAP[platform] ?? DEFAULT_RESULTS_CAP;
}

/** Results asked per source on a platform. */
export function platformResultsPerSeed(platform) {
  return PLATFORM_RESULTS_PER_SEED[platform] ?? DEFAULT_RESULTS_PER_SEED;
}

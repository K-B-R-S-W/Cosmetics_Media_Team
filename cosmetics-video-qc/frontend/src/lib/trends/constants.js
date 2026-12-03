/**
 * Trends constants.
 *
 * This file MUST stay byte-for-byte consistent in meaning with
 * backend/trends/constants.py, which is the authority for the scan defaults.
 * tests/trendsConstants.test.mjs reads both files and fails on any drift.
 */

export const TRENDS_TAB_LATEST = "latest";
export const TRENDS_TAB_SHORTLIST = "shortlist";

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
 * Sort keys the API accepts; anything else falls back to outlier (reach).
 * The keys are the stored column names and never change; only the labels read
 * as plain wording, because "Outlier" made the team ask "what is 0.1x outlier?".
 */
export const SORT_KEYS = ["outlier", "views", "share_rate"];
export const SORT_LABELS = {
  outlier: "Reach (views vs followers)",
  views: "Views",
  share_rate: "Share rate",
};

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

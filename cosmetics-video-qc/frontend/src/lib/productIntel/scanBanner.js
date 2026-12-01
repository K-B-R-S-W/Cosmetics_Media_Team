/**
 * CHECKPOINT 17 Step 3: the Product Intel banner, from real data only.
 *
 * The old banner said "Automatic start-up is off" whenever `wake.enabled ===
 * false`, which was a build flag, not a fact. The banner now reads:
 *
 *   running      a fresh shared heartbeat AND a Product Intel job running
 *   not_started  the wake is disabled or failed - with its real reason
 *   starting     a start was requested or the worker is alive on other work,
 *                but no Product Intel job is running yet
 *   queued       no wake result and no heartbeat: waiting for a worker
 *   null         nothing is queued or running
 *
 * "Nothing is lost" belongs to the not-started case ONLY: that is the only
 * state where the rows would wait indefinitely without a person starting one.
 */

const ACTIVE = new Set(["queued", "running"]);

export function scanIsLive(scan, stores = []) {
  if (scan && ACTIVE.has(String(scan.status || ""))) return true;
  return (stores || []).some((row) => ACTIVE.has(String(row.status || "")));
}

function wakeDidNotStart(wake) {
  if (!wake) return false;
  return (
    wake.enabled === false
    || wake.reason === "disabled"
    || wake.reason === "failed"
  );
}

export function scanBannerState({ scan = null, stores = [], worker = null, wake = null } = {}) {
  if (!scanIsLive(scan, stores)) return null;

  const fresh = worker?.heartbeat_fresh === true;
  const kind = worker?.running_job_kind || null;

  // Running: the shared heartbeat is fresh AND it says a store job is running.
  if (fresh && kind === "product_intel") {
    return {
      state: "running",
      tone: "ok",
      title: "Running",
      text: "The worker is reading the selected stores. You can close this page; results appear as each store finishes.",
    };
  }

  // Not started: the wake was off or failed. The rows stay queued.
  if (wakeDidNotStart(wake)) {
    return {
      state: "not_started",
      tone: "warn",
      title: "Queued - worker not started",
      text: `${wake.message || "The worker did not start."} Nothing is lost: the scan stays queued until a worker starts.`,
    };
  }

  // Starting: a start was requested (or the worker is alive on another job).
  if (fresh || wake?.started || wake?.already_running) {
    return {
      state: "starting",
      tone: "info",
      title: "Starting",
      text: fresh
        ? "The worker is running another job. This scan starts as soon as that job finishes."
        : "The worker start was requested. Waiting for its heartbeat.",
    };
  }

  return {
    state: "queued",
    tone: "info",
    title: "Queued",
    text: "Waiting for a worker to pick the scan up.",
  };
}

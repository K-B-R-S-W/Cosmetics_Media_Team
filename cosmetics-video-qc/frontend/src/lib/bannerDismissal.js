/**
 * P9 STEP 2 — dismissal state for the result banners.
 *
 * Kept out of the component so the key rule is unit-testable: a dismissed banner stays
 * dismissed only for the result it belongs to. A new run id (or a new timestamp) produces
 * a new key, so the next scan or check shows its banner again.
 */

const PREFIX = "competitors:banner:";

export function dismissKeyFor({ runId, finishedAt, message } = {}) {
  if (runId) return `run:${runId}`;
  if (finishedAt) return `at:${finishedAt}`;
  return message ? `msg:${message}` : null;
}

export function bannerStorageKey(kind) {
  return PREFIX + kind;
}

export function readDismissed(storage, kind) {
  try {
    return storage ? storage.getItem(bannerStorageKey(kind)) : null;
  } catch (_) {
    return null;
  }
}

export function writeDismissed(storage, kind, dismissKey) {
  try {
    if (!storage) return;
    if (dismissKey) storage.setItem(bannerStorageKey(kind), dismissKey);
    else storage.removeItem(bannerStorageKey(kind));
  } catch (_) {
    // Private mode or a full quota: the banner simply stays open.
  }
}

/** Is this banner hidden right now? A banner without a key is never auto-hidden. */
export function isDismissed(storage, kind, dismissKey) {
  return Boolean(dismissKey) && readDismissed(storage, kind) === dismissKey;
}

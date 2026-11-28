/**
 * CHECKPOINT 14 D14.4a — dismissal state for a Product Intel notice.
 *
 * The Price Changes notice ("… track fewer than 50 URLs") had no close button and
 * appeared on every visit. It is now dismissible and remembered in localStorage,
 * keyed by a SHORT HASH OF THE NOTICE CONTENT: when the list of stores or the
 * threshold changes, the hash changes, the stored key no longer matches, and the
 * notice shows again by itself. Nothing else can re-open it, so a reader who closes
 * it is not nagged on every navigation.
 *
 * This copies the Competitor Intel pattern into the Product Intel scope rather than
 * importing it: the owner's rule is that Competitor Intel files are never edited or
 * imported across. localStorage (not sessionStorage) because the owner asked for
 * "remembered … until the list of stores changes", which outlives a tab.
 */

const PREFIX = "productIntel:notice:";

/**
 * A short, stable, non-cryptographic hash of the notice content.
 *
 * FNV-1a in 32 bits, printed base36: eight or fewer characters, identical for
 * identical text, and it changes when any store or the threshold changes. This is a
 * cache key, not a security primitive, so a collision would only mean a notice
 * stays closed once too long — never a leak.
 */
export function noticeHash(text) {
  const value = String(text || "");
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

export function noticeStorageKey(kind, text) {
  return `${PREFIX}${kind}:${noticeHash(text)}`;
}

export function isNoticeDismissed(storage, kind, text) {
  try {
    if (!storage) return false;
    return storage.getItem(noticeStorageKey(kind, text)) === "1";
  } catch {
    return false;
  }
}

export function dismissNotice(storage, kind, text) {
  try {
    if (!storage) return;
    storage.setItem(noticeStorageKey(kind, text), "1");
  } catch {
    // Private mode or a full quota: the notice simply stays open this visit.
  }
}

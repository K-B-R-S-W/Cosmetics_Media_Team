import test from "node:test";
import assert from "node:assert/strict";

import {
  dismissNotice,
  isNoticeDismissed,
  noticeHash,
  noticeStorageKey,
} from "../src/lib/productIntel/noticeDismissal.js";

/**
 * CHECKPOINT 14 D14.4a — the Price Changes notice must stay closed until the list
 * of stores changes, and never be hidden for a different list.
 *
 * A tiny in-memory localStorage stand-in keeps this a pure unit test.
 */
function fakeStorage() {
  const store = new Map();
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    _dump: () => Object.fromEntries(store),
  };
}

const CONTENT_A = "50|angelsbeauty.lk (0),janet.lk (0)";
const CONTENT_B = "50|angelsbeauty.lk (0),janet.lk (0),newstore.lk (3)";

test("the hash is short, stable and content-sensitive", () => {
  const first = noticeHash(CONTENT_A);
  const second = noticeHash(CONTENT_A);
  assert.equal(first, second, "the same content must hash the same");
  assert.ok(first.length <= 8, `hash should be short, got ${first.length}`);
  assert.notEqual(noticeHash(CONTENT_A), noticeHash(CONTENT_B));
  assert.equal(noticeHash(""), noticeHash(""));
});

test("the storage key includes the hash, so a content change re-opens the notice", () => {
  const keyA = noticeStorageKey("tracked-slices", CONTENT_A);
  const keyB = noticeStorageKey("tracked-slices", CONTENT_B);
  assert.notEqual(keyA, keyB);
  assert.match(keyA, /^productIntel:notice:tracked-slices:/);
});

test("dismissing hides it for that content and only that content", () => {
  const storage = fakeStorage();
  assert.equal(isNoticeDismissed(storage, "tracked-slices", CONTENT_A), false);

  dismissNotice(storage, "tracked-slices", CONTENT_A);
  assert.equal(isNoticeDismissed(storage, "tracked-slices", CONTENT_A), true);

  // The list of stores changed, so the notice shows again BY ITSELF.
  assert.equal(isNoticeDismissed(storage, "tracked-slices", CONTENT_B), false);
});

test("a different notice kind is independent", () => {
  const storage = fakeStorage();
  dismissNotice(storage, "tracked-slices", CONTENT_A);
  assert.equal(isNoticeDismissed(storage, "some-other-notice", CONTENT_A), false);
});

test("a storage failure never throws and never hides the notice", () => {
  const broken = {
    getItem() {
      throw new Error("quota");
    },
    setItem() {
      throw new Error("quota");
    },
  };
  assert.equal(isNoticeDismissed(broken, "kind", CONTENT_A), false);
  // Dismissing must not crash the page.
  assert.doesNotThrow(() => dismissNotice(broken, "kind", CONTENT_A));
});

test("a missing storage (server render) is treated as not dismissed", () => {
  assert.equal(isNoticeDismissed(null, "kind", CONTENT_A), false);
  assert.doesNotThrow(() => dismissNotice(null, "kind", CONTENT_A));
});

test("the hash does not depend on key order of unrelated text, only on content", () => {
  // The hash is over the exact string, so a reordered store list is a different
  // notice — which is intended: the owner asked for "until the list changes".
  const reordered = "50|janet.lk (0),angelsbeauty.lk (0)";
  assert.notEqual(noticeHash(CONTENT_A), noticeHash(reordered));
});

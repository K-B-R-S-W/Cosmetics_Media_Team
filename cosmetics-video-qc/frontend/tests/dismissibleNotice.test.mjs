import test from "node:test";
import assert from "node:assert/strict";

import { dismissKeyFor, isDismissed, readDismissed, writeDismissed } from "../src/lib/bannerDismissal.js";

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    map,
  };
}

test("the dismiss key follows the run id, then the finish time, then the message", () => {
  assert.equal(dismissKeyFor({ runId: "run-1", finishedAt: "2026-11-09T19:00:00Z" }), "run:run-1");
  assert.equal(dismissKeyFor({ finishedAt: "2026-11-09T19:00:00Z" }), "at:2026-11-09T19:00:00Z");
  assert.equal(dismissKeyFor({ message: "Check queued" }), "msg:Check queued");
  assert.equal(dismissKeyFor({}), null);
});

test("a dismissal is remembered per banner kind in session storage", () => {
  const storage = memoryStorage();
  const scanKey = dismissKeyFor({ runId: "run-1" });
  writeDismissed(storage, "scan", scanKey);
  assert.equal(readDismissed(storage, "scan"), "run:run-1");
  // Another banner is unaffected.
  assert.equal(readDismissed(storage, "check"), null);
});

test("a NEW run shows the banner again (the stored key no longer matches)", () => {
  const storage = memoryStorage();
  writeDismissed(storage, "scan", dismissKeyFor({ runId: "run-1" }));
  const nextKey = dismissKeyFor({ runId: "run-2" });
  assert.notEqual(readDismissed(storage, "scan"), nextKey);
});

test("a storage error never breaks the page", () => {
  const broken = {
    getItem: () => { throw new Error("denied"); },
    setItem: () => { throw new Error("denied"); },
    removeItem: () => { throw new Error("denied"); },
  };
  assert.equal(readDismissed(broken, "scan"), null);
  assert.doesNotThrow(() => writeDismissed(broken, "scan", "run:1"));
});

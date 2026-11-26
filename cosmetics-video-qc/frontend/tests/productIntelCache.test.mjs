import test from "node:test";
import assert from "node:assert/strict";

import {
  abortKey,
  cacheSize,
  cachedRequest,
  entryOf,
  invalidate,
  resetCacheForTests,
} from "../src/lib/productIntel/cache.js";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test.beforeEach(() => resetCacheForTests());

test("a fresh cache entry is served without a request", async () => {
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    return { n: calls };
  };
  const first = await cachedRequest("k", fetcher, { ttlMs: 60_000 });
  const second = await cachedRequest("k", fetcher, { ttlMs: 60_000 });
  assert.equal(first.data.n, 1);
  assert.equal(second.data.n, 1);
  assert.equal(second.status, "fresh");
  assert.equal(calls, 1);
});

test("a stale entry is returned immediately while a refresh runs", async () => {
  let version = 1;
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    return { n: version };
  };
  await cachedRequest("k", fetcher, { ttlMs: 0 });
  version = 2;
  const pending = deferred();
  const backgroundFetcher = async () => {
    calls += 1;
    await pending.promise;
    return { n: 3 };
  };
  const result = await cachedRequest("k", backgroundFetcher, { ttlMs: 0, background: true });
  assert.equal(result.status, "stale");
  assert.equal(result.data.n, 1);
  pending.resolve();
  await new Promise((resolve) => setTimeout(resolve, 10));
  const after = await cachedRequest("k", async () => ({ n: 99 }), { ttlMs: 60_000 });
  assert.equal(after.data.n, 3);
  assert.equal(calls, 2);
});

test("concurrent callers share one in-flight request", async () => {
  let calls = 0;
  const pending = deferred();
  const fetcher = async () => {
    calls += 1;
    await pending.promise;
    return { n: 1 };
  };
  const a = cachedRequest("k", fetcher, { ttlMs: 0 });
  const b = cachedRequest("k", fetcher, { ttlMs: 0 });
  pending.resolve();
  const [first, second] = await Promise.all([a, b]);
  assert.equal(first.data.n, 1);
  assert.equal(second.data.n, 1);
  assert.equal(calls, 1);
});

test("a changed key aborts that key's request, not the shared one", async () => {
  const aborted = [];
  const slowFetcher = (signal) =>
    new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => {
        aborted.push("old");
        const error = new Error("aborted");
        error.name = "AbortError";
        reject(error);
      });
      setTimeout(() => resolve({ n: 1 }), 50);
    });
  const oldRequest = cachedRequest("prices?brand=a", slowFetcher, { ttlMs: 0 }).catch(
    (error) => error,
  );
  abortKey("prices?brand=a");
  const newResult = await cachedRequest("prices?brand=b", async () => ({ n: 2 }), {
    ttlMs: 0,
  });
  await oldRequest;
  assert.deepEqual(aborted, ["old"]);
  assert.equal(newResult.data.n, 2);
});

test("the cache is bounded to 20 entries and evicts the oldest", async () => {
  for (let index = 0; index < 25; index += 1) {
    await cachedRequest(`key-${index}`, async () => ({ n: index }), { ttlMs: 60_000 });
  }
  assert.equal(cacheSize(), 20);
  const newest = await cachedRequest("key-24", async () => ({ n: 999 }), { ttlMs: 60_000 });
  assert.equal(newest.data.n, 24);
  const oldest = await cachedRequest("key-0", async () => ({ n: 0, fresh: true }), { ttlMs: 60_000 });
  assert.equal(oldest.data.fresh, true);
});

test("invalidate drops a prefix and leaves other keys", async () => {
  await cachedRequest("overview?a=1", async () => ({ n: 1 }), { ttlMs: 60_000 });
  await cachedRequest("prices?a=1", async () => ({ n: 2 }), { ttlMs: 60_000 });
  invalidate("/api/product-intel/prices");
  assert.equal(cacheSize(), 2);
  invalidate();
  assert.equal(cacheSize(), 0);
});

test("a failed refresh keeps the last good data and records the error", async () => {
  await cachedRequest("k", async () => ({ n: 1 }), { ttlMs: 0 });
  await assert.rejects(
    cachedRequest("k", async () => {
      throw new Error("boom");
    }, { ttlMs: 0 }),
    /boom/,
  );
  const entry = entryOf("k");
  assert.equal(entry.data.n, 1);
  assert.match(entry.error.message, /boom/);
  // The last good timestamp is preserved, so the entry is still usable.
  const after = await cachedRequest("k", async () => ({ n: 2 }), { ttlMs: 60_000 });
  assert.equal(after.data.n, 1);
  assert.equal(after.status, "fresh");
});

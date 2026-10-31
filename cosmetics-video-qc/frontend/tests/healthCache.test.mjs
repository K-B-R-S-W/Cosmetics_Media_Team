import test from "node:test";
import assert from "node:assert/strict";
import { createHealthCache } from "../src/lib/healthCache.js";

test("health cache coalesces concurrent loads and serves a short-lived result", async () => {
  const cache = createHealthCache(2000);
  let calls = 0;
  const loader = async () => {
    calls += 1;
    return { statusCode: 200, body: { status: "ok" } };
  };
  const [first, second] = await Promise.all([cache.get(loader, 100), cache.get(loader, 100)]);
  assert.equal(calls, 1);
  assert.equal(first, second);
  assert.equal(await cache.get(loader, Date.now()), first);
  assert.equal(calls, 1);
});

test("health cache clears stale data when loader fails and retries on next request", async () => {
  const cache = createHealthCache(50);
  const good = { statusCode: 200, body: { status: "ok" } };
  await cache.get(async () => good, 100);

  await new Promise((r) => setTimeout(r, 60));

  await assert.rejects(() => cache.get(async () => { throw new Error("db down"); }, Date.now()));

  let retried = 0;
  const result = await cache.get(async () => { retried += 1; return good; }, Date.now());
  assert.equal(retried, 1);
  assert.deepStrictEqual(result, good);
});

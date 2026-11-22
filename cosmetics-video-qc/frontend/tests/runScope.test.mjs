import test from "node:test";
import assert from "node:assert/strict";

import { canonicalRunType, detailsWithScope, scopeKey } from "../src/lib/runScope.js";

// RUN 2 / W5. The partial unique index in migration 028 keys on this string, and
// the Python enqueue paths build it too. These cases mirror
// backend/tests/test_run_scope.py, so the two implementations cannot drift.

test("the key is readable and matches the Python format", () => {
  assert.equal(scopeKey("competitor_posts", "all", "all", 7), "competitor_posts:all:all:7");
  assert.equal(scopeKey("competitor_ads", "all", "all"), "competitor_ads:all:all");
});

test("the same work always produces the same key", () => {
  assert.equal(
    scopeKey("competitor_posts", "all", "all", 7),
    scopeKey("competitor_posts", "all", "all", 7),
  );
});

test("different work produces a different key", () => {
  const keys = new Set([
    scopeKey("competitor_posts", "all", "all", 7),
    scopeKey("competitor_posts", "all", "all", 30),
    scopeKey("competitor_posts", "instagram", "all", 7),
    scopeKey("competitor_posts", "all", "somebrand", 7),
    scopeKey("competitor_ads", "all", "all", 7),
  ]);
  assert.equal(keys.size, 5);
});

test("the legacy run_type folds onto the new one", () => {
  assert.equal(canonicalRunType("competitor"), "competitor_posts");
  assert.equal(
    scopeKey("competitor", "all", "all", 7),
    scopeKey("competitor_posts", "all", "all", 7),
  );
});

test("missing values become all", () => {
  assert.equal(scopeKey("competitor_posts"), "competitor_posts:all:all");
});

test("an invalid window is omitted", () => {
  for (const days of [null, undefined, 0, -1, "", "abc", true]) {
    assert.equal(scopeKey("competitor_posts", "all", "all", days), "competitor_posts:all:all");
  }
  assert.equal(scopeKey("competitor_posts", "all", "all", "14"), "competitor_posts:all:all:14");
});

test("the key stays a single token", () => {
  const key = scopeKey("competitor_posts", "all", "../../etc passwd");
  assert.equal(key, "competitor_posts:all:etc-passwd");
});

test("details gain the scope without losing existing keys", () => {
  assert.deepEqual(detailsWithScope({ days: 7, trigger: "manual" }, "k:1"), {
    days: 7,
    trigger: "manual",
    scope_key: "k:1",
  });
  assert.deepEqual(detailsWithScope(null, "k:2"), { scope_key: "k:2" });
});

test("the API inserts carry the scope key column", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  for (const rel of [
    "src/app/api/competitors/route.js",
    "src/app/api/competitors/ads/route.js",
    "src/app/api/competitors/profiles/route.js",
    "src/lib/competitorCron.js",
  ]) {
    const source = fs.readFileSync(path.join(root, rel), "utf8");
    assert.match(source, /scope_key:\s*key/, `${rel} must write scope_key`);
    assert.match(source, /duplicate key|23505/i, `${rel} must handle the unique violation`);
  }
});

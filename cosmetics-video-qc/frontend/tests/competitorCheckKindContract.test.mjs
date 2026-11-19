import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CHECK_RUN_KIND,
  POST_REFRESH_KIND,
} from "../src/lib/competitorCheck.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND = path.resolve(HERE, "..");
const MIGRATION = process.env.COMPETITOR_CHECK_MIGRATION || path.join(
  FRONTEND, "..", "backend", "db", "migration_021_post_metric_snapshots.sql",
);
const CHECK_ROUTE = path.join(
  FRONTEND, "src", "app", "api", "competitors", "check", "route.js",
);
const REFRESH_ROUTE = path.join(
  FRONTEND, "src", "app", "api", "competitors", "posts", "refresh", "route.js",
);

function allowedKinds() {
  const text = fs.readFileSync(MIGRATION, "utf8");
  const match = text.match(/CHECK\s*\(\s*kind\s+IN\s*\(([^)]*)\)\s*\)/i);
  assert.ok(match, "migration_021 must declare the competitor_check_runs kind CHECK");
  return new Set([...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]));
}

// The frontend has no runtime Supabase fake in these tests, so this small fake
// enforces the same CHECK on insert/update. A wrong literal must fail here.
function fakeCheckRunInsert(row, allowed = allowedKinds()) {
  const stored = { kind: CHECK_RUN_KIND, ...row };
  if (!allowed.has(stored.kind)) {
    throw new Error("competitor_check_runs_kind_check");
  }
  return stored;
}

test("frontend constants are inside the migration CHECK", () => {
  const allowed = allowedKinds();
  assert.deepEqual([...allowed].sort(), ["brand_check", "post_refresh"]);
  assert.ok(allowed.has(CHECK_RUN_KIND));
  assert.ok(allowed.has(POST_REFRESH_KIND));
});

test("the check route inserts the brand_check constant", () => {
  const source = fs.readFileSync(CHECK_ROUTE, "utf8");
  assert.match(source, /kind:\s*CHECK_RUN_KIND/);
  assert.doesNotMatch(source, /kind:\s*"competitor_check"/);
  assert.equal(fakeCheckRunInsert({ kind: CHECK_RUN_KIND }).kind, "brand_check");
});

test("the post-refresh routes use the post_refresh constant", () => {
  const frontend = fs.readFileSync(REFRESH_ROUTE, "utf8");
  assert.match(frontend, /kind:\s*POST_REFRESH_KIND/);
  assert.doesNotMatch(frontend, /kind:\s*"post_refresh"/);
  assert.equal(fakeCheckRunInsert({ kind: POST_REFRESH_KIND }).kind, "post_refresh");
});

test("the honest fake rejects a kind outside the constraint", () => {
  assert.throws(
    () => fakeCheckRunInsert({ kind: "competitor_check" }),
    /competitor_check_runs_kind_check/,
  );
});

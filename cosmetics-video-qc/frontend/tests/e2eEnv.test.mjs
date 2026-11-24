/**
 * RUN 13: the e2e recipe must never reach live storage.
 *
 * specs/e2e/support/e2eEnv.mjs is the only place the environment is built, and the
 * last test here proves the trick it relies on against the installed @next/env:
 * a present-but-empty variable is not replaced by .env.local.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

import {
  DUMMY_BUCKETS,
  e2eEnv,
  isDummyBucket,
  assertNoLiveStorage,
  STORAGE_ENV_NAMES,
} from "../e2e/support/e2eEnv.mjs";

const LIVE = "cosmetics-media-live";

test("a live bucket aborts the run", () => {
  assert.throws(() => assertNoLiveStorage({ S3_BUCKET: LIVE }), /Refusing to run e2e/);
  assert.throws(() => assertNoLiveStorage({ S3_BUCKET: "  Cosmetics-Media-Live  " }), /live bucket/);
});

test("a missing or dummy bucket does not abort", () => {
  assert.doesNotThrow(() => assertNoLiveStorage({}));
  for (const name of DUMMY_BUCKETS) {
    assert.doesNotThrow(() => assertNoLiveStorage({ S3_BUCKET: name }), `bucket ${name}`);
  }
  assert.equal(isDummyBucket(" CI-Dummy "), true);
  assert.equal(isDummyBucket(LIVE), false);
});

test("the recipe pins the documented environment", () => {
  const env = e2eEnv({ S3_BUCKET: "" });
  assert.equal(env.ON_DEMAND_WAKE, "local");
  assert.match(env.NEXT_PUBLIC_SUPABASE_URL, /^https:\/\/e2e-dummy\./);
  assert.equal(env.SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_URL);
  assert.match(env.SUPABASE_SERVICE_ROLE_KEY, /^e2e-dummy/);
  for (const name of STORAGE_ENV_NAMES) {
    assert.equal(env[name], "", `${name} must be present-but-empty`);
  }
});

test("the recipe refuses a live bucket instead of blanking it", () => {
  assert.throws(() => e2eEnv({ S3_BUCKET: LIVE }), /live bucket/);
});

test("the playwright config guards and blanks storage for the dev server", () => {
  const config = fs.readFileSync(new URL("../playwright.config.mjs", import.meta.url), "utf8");
  assert.match(config, /assertNoLiveStorage\(process\.env\)/);
  assert.match(config, /\.\.\.E2E_STORAGE_ENV/);
});

test("npm run e2e runs the documented recipe", () => {
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.scripts.e2e, "node scripts/e2e.mjs");
});

test("a blank storage variable survives frontend/.env.local", () => {
  // @next/env is CommonJS with no named ESM export.
  const { loadEnvConfig } = createRequire(import.meta.url)("@next/env");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-env-"));
  fs.writeFileSync(
    path.join(dir, ".env.local"),
    `S3_BUCKET=${LIVE}\nS3_ENDPOINT_URL=https://live.invalid\n`,
    "utf8",
  );

  const env = e2eEnv({ S3_BUCKET: "" });
  const saved = { S3_BUCKET: process.env.S3_BUCKET, S3_ENDPOINT_URL: process.env.S3_ENDPOINT_URL };
  try {
    for (const name of STORAGE_ENV_NAMES) process.env[name] = env[name];
    // Same loader `next dev` uses. It only sets names that are absent.
    loadEnvConfig(dir, true, { info() {}, error() {} });
    assert.equal(process.env.S3_BUCKET, "", ".env.local must not win over a blank S3_BUCKET");
    assert.equal(process.env.S3_ENDPOINT_URL, "");
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

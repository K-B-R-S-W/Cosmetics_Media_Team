/**
 * RUN 13: the one environment every e2e run uses.
 *
 * The suite is offline by design: the identity provider is a local fake
 * (fakeSupabase.mjs) and every API route the specs need is mocked. Storage was the
 * one exception. RUN 12 found a spec that let the analyzer PUT a file to whatever
 * /api/analyze/upload-url signed, and in a folder that has frontend/.env.local that
 * signature points at the LIVE bucket — the test passed only because the upload
 * really happened.
 *
 * Two things keep that from coming back:
 *
 *   1. `assertNoLiveStorage()` aborts a run whose shell exports a real S3_BUCKET.
 *      Dummy values (see DUMMY_BUCKETS) are fine: they cannot reach anything.
 *   2. The child environment carries every S3_* name as an EMPTY STRING rather than
 *      deleting it. @next/env only sets a variable that is not already present, so a
 *      present-but-empty S3_BUCKET stops .env.local from supplying the real one.
 *      tests/e2eEnv.test.mjs proves this against the installed @next/env.
 */

/** Dummy Supabase values. Nothing here may match a real project ref. */
export const E2E_SUPABASE_URL = "https://e2e-dummy.supabase.co";
export const E2E_SUPABASE_ANON_KEY = "e2e-dummy-anon-key";
export const E2E_SUPABASE_SERVICE_ROLE_KEY = "e2e-dummy-service-role-key";
export const E2E_ON_DEMAND_WAKE = "local";

/**
 * Bucket names that cannot be a live bucket. Anything else aborts the run.
 * "" is included because "storage not configured" is the normal e2e state.
 */
export const DUMMY_BUCKETS = Object.freeze([
  "",
  "ci-dummy",
  "e2e-dummy",
  "dummy",
  "dummy-bucket",
  "test",
  "test-bucket",
  "example",
]);

/** Every storage name the app reads; each one is blanked for an e2e run. */
export const STORAGE_ENV_NAMES = Object.freeze([
  "S3_ENDPOINT_URL",
  "S3_ENDPOINT_URL_S3",
  "S3_ENDPOINT_URL_IAM",
  "S3_REGION",
  "S3_BUCKET",
  "S3_ACCESS_KEY_ID",
  "S3_SECRET_ACCESS_KEY",
]);

export function isDummyBucket(value) {
  return DUMMY_BUCKETS.includes(String(value ?? "").trim().toLowerCase());
}

/**
 * Throw when the caller exported a real bucket.
 *
 * It throws instead of blanking on purpose: a live S3_BUCKET in a shell normally
 * means the operator is pointing the app at production and should not silently get a
 * different environment. `.env.local` is not inspected for this — it is neutralised
 * by `e2eEnv()` instead, so the documented recipe keeps working in a normal checkout.
 */
export function assertNoLiveStorage(env = process.env) {
  const bucket = String(env.S3_BUCKET ?? "").trim();
  if (isDummyBucket(bucket)) return;
  throw new Error(
    [
      `Refusing to run e2e: S3_BUCKET=${bucket} looks like a live bucket.`,
      "",
      "The suite must never read live storage. Either",
      "  - unset S3_BUCKET for this shell, or",
      "  - use a dummy name (ci-dummy, e2e-dummy, dummy, test, example).",
      "",
      "`npm run e2e` then runs with every S3_* variable blank, which also stops",
      "frontend/.env.local from supplying one.",
    ].join("\n"),
  );
}

/**
 * The child environment for `npm run e2e`: dummy Supabase, the local wake provider,
 * and storage pinned to unconfigured.
 */
export function e2eEnv(base = process.env) {
  assertNoLiveStorage(base);
  const env = {
    ...base,
    NEXT_PUBLIC_SUPABASE_URL: E2E_SUPABASE_URL,
    SUPABASE_URL: E2E_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: E2E_SUPABASE_ANON_KEY,
    SUPABASE_ANON_KEY: E2E_SUPABASE_ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: E2E_SUPABASE_SERVICE_ROLE_KEY,
    ON_DEMAND_WAKE: E2E_ON_DEMAND_WAKE,
    NEXT_TELEMETRY_DISABLED: "1",
  };
  for (const name of STORAGE_ENV_NAMES) env[name] = "";
  return env;
}

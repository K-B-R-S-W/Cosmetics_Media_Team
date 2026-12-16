/**
 * P4.2 STEP 0 — Playwright configuration.
 *
 * Chromium only. The dev server runs on a free port with the Supabase URL pointed at the
 * local fake identity provider (e2e/support/fakeSupabase.mjs), so the real login flow is
 * exercised without weakening production auth and without any live Supabase data.
 * Screenshots and traces land in frontend/test-results (gitignored).
 */
import { defineConfig, devices } from "@playwright/test";
import { FAKE_SUPABASE_PORT } from "./e2e/support/fakeSupabase.mjs";
import { assertNoLiveStorage, STORAGE_ENV_NAMES } from "./e2e/support/e2eEnv.mjs";

const PORT = 3100;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const FAKE_SUPABASE_URL = `http://127.0.0.1:${FAKE_SUPABASE_PORT}`;

// RUN 13: the suite must never read live storage. A shell that exports a real bucket is
// refused here (before any server starts), and the dev server is handed every S3_* name
// as an empty string — present-but-empty, so @next/env will not fill it from
// frontend/.env.local. `npm run e2e` does the same for the whole run.
assertNoLiveStorage(process.env);
const E2E_STORAGE_ENV = Object.fromEntries(STORAGE_ENV_NAMES.map((name) => [name, ""]));

// `next dev` hides some router-cache behaviour that only the production bundle
// shows. Set PLAYWRIGHT_PROD=1 for the specs that must run against `next build`
// + `next start`; the default full run stays on the fast dev server.
const PRODUCTION_WEB_SERVER = process.env.PLAYWRIGHT_PROD === "1";

// Started here (and again per worker) so the identity provider is up before the web
// server answers its first request. RUN 11 / F-27: the strict variant probes
// /auth/v1/health first, so a provider from THIS run is reused while a leftover
// provider from a previous run fails loudly instead of silently reusing consumed
// one-shot tokens.
//
// CHECKPOINT 10 F.2: the provider is started by `e2e/global-setup.mjs`, not here.
// Playwright evaluates this config in its own module instance, so a start from
// here could never be told apart from a leftover provider by the pre-flight. The
// global setup runs once, before any spec and before the web server, and it both
// refuses a leftover provider and binds a fresh one.
export default defineConfig({
  testDir: "./e2e",
  // CHECKPOINT 10 F.2: fail fast, with the kill command, when a fake-Supabase
  // provider from a previous run still holds port 54321. Without this a stale
  // provider is silently reused and six auth specs fail.
  globalSetup: "./e2e/global-setup.mjs",
  // e2e/audit/* are READ-ONLY EVIDENCE COLLECTORS from the RUN 10 audit, not
  // regression tests: they write screenshots and JSON into tracked files under
  // docs/audits/final-check-assets/ and are meant to be run explicitly with
  // `npx playwright test --config=e2e/audit/audit.config.mjs`. Left in the default
  // sweep they re-write tracked evidence on every test run and two serial workers
  // can collide on the same JSON file (seen as "UNKNOWN: unknown error, open …").
  testIgnore: "**/audit/**",
  outputDir: "test-results",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["html", { outputFolder: "playwright-report", open: "never" }]],
  use: {
    baseURL: BASE_URL,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "off",
    viewport: { width: 1440, height: 900 },
    actionTimeout: 15_000,
  },
  projects: [
    { name: "setup", testMatch: /auth\.setup\.mjs/ },
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
        storageState: ".auth/state.json",
      },
      dependencies: ["setup"],
    },
  ],
  webServer: {
    command: PRODUCTION_WEB_SERVER
      ? `npx next build && npx next start -p ${PORT}`
      : `npx next dev -p ${PORT}`,
    url: BASE_URL,
    reuseExistingServer: PRODUCTION_WEB_SERVER ? false : !process.env.CI,
    timeout: 180_000,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      NEXT_PUBLIC_SUPABASE_URL: FAKE_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "e2e-anon-key",
      SUPABASE_URL: FAKE_SUPABASE_URL,
      SUPABASE_ANON_KEY: "e2e-anon-key",
      // Dummy: the middleware reads the department switch from the fake provider with
      // it, and a present value stops .env.local from supplying the real key.
      SUPABASE_SERVICE_ROLE_KEY: "e2e-service-role-key",
      OWNER_EMAILS: "owner@media.cosmetics.lk",
      NEXT_TELEMETRY_DISABLED: "1",
      ...E2E_STORAGE_ENV,
    },
  },
});

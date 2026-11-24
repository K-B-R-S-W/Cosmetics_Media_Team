/**
 * RUN 14 — FINAL AUDIT #2 (read-only). Dedicated Playwright config for the audit specs.
 *
 * The default config ignores `**\/audit/**` on purpose (F-32), so the evidence
 * collectors need their own config. This one:
 *   - runs on port 3101 (the regression suite uses 3100; this can run beside it),
 *   - starts the local fake GoTrue provider and signs in through the real /login page,
 *   - hands the dev server every S3_* name as a blank string, so a checkout with a
 *     frontend/.env.local can never sign a request against the live bucket,
 *   - writes screenshots and JSON under docs/audits/final-check-2-assets/.
 *
 * Run from cosmetics-video-qc/frontend:
 *   npx playwright test --config=e2e/audit/playwright.audit.config.mjs
 */
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { ensureFakeSupabaseStrict, FAKE_SUPABASE_PORT } from "../support/fakeSupabase.mjs";
import { STORAGE_ENV_NAMES } from "../support/e2eEnv.mjs";

const PORT = 3101;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const FAKE_SUPABASE_URL = `http://127.0.0.1:${FAKE_SUPABASE_PORT}`;
const FE_ROOT = path.resolve(import.meta.dirname, "..", "..");
const AUDIT_STATE = path.join(FE_ROOT, "e2e", "audit", ".auth", "state.json");

const startup = ensureFakeSupabaseStrict();
if (startup && typeof startup.then === "function") {
  startup.catch((error) => {
    console.error(`[audit] the fake Supabase provider did not start: ${error?.message || error}`);
    process.exitCode = 1;
  });
}

const STORAGE_ENV = Object.fromEntries(STORAGE_ENV_NAMES.map((name) => [name, ""]));

export default defineConfig({
  testDir: ".",
  testMatch: /\.audit\.spec\.mjs$/,
  outputDir: path.join(FE_ROOT, "test-results", "audit2"),
  timeout: 240_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: BASE_URL,
    trace: "off",
    screenshot: "only-on-failure",
    video: "off",
    viewport: { width: 1440, height: 900 },
    actionTimeout: 20_000,
  },
  projects: [
    { name: "setup", testMatch: /audit\.setup\.mjs/ },
    {
      name: "audit",
      use: { ...devices["Desktop Chrome"], storageState: AUDIT_STATE },
      dependencies: ["setup"],
    },
  ],
  webServer: {
    command: `npx next dev -p ${PORT}`,
    cwd: FE_ROOT,
    url: BASE_URL,
    reuseExistingServer: false,
    timeout: 240_000,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      NEXT_PUBLIC_SUPABASE_URL: FAKE_SUPABASE_URL,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "e2e-anon-key",
      SUPABASE_URL: FAKE_SUPABASE_URL,
      SUPABASE_ANON_KEY: "e2e-anon-key",
      SUPABASE_SERVICE_ROLE_KEY: "e2e-dummy-service-role-key",
      NEXT_TELEMETRY_DISABLED: "1",
      ON_DEMAND_WAKE: "local",
      ...STORAGE_ENV,
    },
  },
});

#!/usr/bin/env node
/**
 * `npm run e2e` — the documented local recipe (see docs/ci-cd.md).
 *
 * Extra arguments go straight to Playwright, so `npm run e2e -- on-demand-worker-p39
 * .spec.mjs --headed` works. The environment comes from e2e/support/e2eEnv.mjs:
 * dummy Supabase, ON_DEMAND_WAKE=local and every S3_* blank, so the suite can never
 * sign a request against the live bucket in frontend/.env.local.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { e2eEnv, E2E_SUPABASE_URL } from "../e2e/support/e2eEnv.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.dirname(here);
const cli = path.join(frontend, "node_modules", "@playwright", "test", "cli.js");

if (!fs.existsSync(cli)) {
  console.error("Playwright is not installed. Run `npm ci` in cosmetics-video-qc/frontend first.");
  process.exit(1);
}

let env;
try {
  env = e2eEnv(process.env);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}

console.log(
  `[e2e] supabase=${E2E_SUPABASE_URL} on_demand_wake=${env.ON_DEMAND_WAKE} storage=unconfigured`,
);

const child = spawn(process.execPath, [cli, "test", ...process.argv.slice(2)], {
  cwd: frontend,
  env,
  stdio: "inherit",
});

child.on("exit", (code, signal) => {
  process.exitCode = signal ? 1 : (code ?? 1);
});

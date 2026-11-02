import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import process from "node:process";

const root = new URL("..", import.meta.url);

async function startServer(port, authConfigured) {
  const env = {
    ...process.env,
    PORT: String(port),
    SUPABASE_SERVICE_ROLE_KEY: "placeholder-fake-service-key",
  };
  if (authConfigured) {
    env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:9";
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "placeholder-fake-anon-key";
  } else {
    // A single space (not "" and not deleted): @next/env only fills falsy values,
    // so this keeps .env.local from supplying them while hasSupabaseAuthEnv()
    // trims it to empty and returns 503.
    env.NEXT_PUBLIC_SUPABASE_URL = " ";
    env.NEXT_PUBLIC_SUPABASE_ANON_KEY = " ";
  }
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(port)], {
    cwd: root,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`next start exited early: ${output}`);
    try {
      await fetch(`http://127.0.0.1:${port}/api/health`);
      return child;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  child.kill();
  throw new Error(`next start did not become ready: ${output}`);
}

async function stopServer(child) {
  if (child.exitCode !== null) return;
  child.kill();
  await Promise.race([
    new Promise((resolve) => child.once("exit", resolve)),
    new Promise((resolve) => setTimeout(resolve, 5000)),
  ]);
}

const firstPort = 3217;
const configured = await startServer(firstPort, true);
try {
  const health = await fetch(`http://127.0.0.1:${firstPort}/api/health`);
  assert.notEqual(health.status, 401);
  const healthBody = await health.json();
  assert.deepEqual(Object.keys(healthBody).sort(), [
    "deployPaused", "heartbeatFreshness", "reason", "status", "timestamp", "version", "worker",
  ].sort());

  // Signed out: pages redirect to /login, API routes return 401 JSON.
  const page = await fetch(`http://127.0.0.1:${firstPort}/`, { redirect: "manual" });
  assert.equal(page.status, 307);
  assert.match(page.headers.get("location") || "", /\/login/);

  const api = await fetch(`http://127.0.0.1:${firstPort}/api/analyze`, { method: "POST", redirect: "manual" });
  assert.equal(api.status, 401);
  assert.deepEqual(await api.json(), { error: "Authentication required" });

  const login = await fetch(`http://127.0.0.1:${firstPort}/login`, { redirect: "manual" });
  assert.equal(login.status, 200);
} finally {
  await stopServer(configured);
}

// The "missing Supabase env -> 503" branch cannot be exercised against a
// production build: NEXT_PUBLIC_* values are inlined at build time. It is
// covered by tests/middlewareAuth.test.mjs (evaluateRequest with hasEnv: false).



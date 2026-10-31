import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import process from "node:process";

const root = new URL("..", import.meta.url);

async function startServer(port, authConfigured) {
  const env = {
    ...process.env,
    PORT: String(port),
    NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:9",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "placeholder-fake-anon-key",
    SUPABASE_SERVICE_ROLE_KEY: "placeholder-fake-service-key",
  };
  if (authConfigured) {
    env.BASIC_AUTH_USERNAME = "integration-user";
    env.BASIC_AUTH_PASSWORD = "placeholder-integration-password";
  } else {
    delete env.BASIC_AUTH_USERNAME;
    delete env.BASIC_AUTH_PASSWORD;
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

  assert.equal((await fetch(`http://127.0.0.1:${firstPort}/`)).status, 401);
  assert.equal((await fetch(`http://127.0.0.1:${firstPort}/`, {
    headers: { "x-forwarded-authorization": "Basic spoofed" },
  })).status, 401);
  const credentials = Buffer.from("integration-user:placeholder-integration-password").toString("base64");
  assert.equal((await fetch(`http://127.0.0.1:${firstPort}/`, {
    headers: { authorization: `Basic ${credentials}` },
  })).status, 200);
} finally {
  await stopServer(configured);
}

const secondPort = 3218;
const unconfigured = await startServer(secondPort, false);
try {
  assert.equal((await fetch(`http://127.0.0.1:${secondPort}/`)).status, 503);
} finally {
  await stopServer(unconfigured);
}

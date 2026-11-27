/**
 * CHECKPOINT 10 F.2 — pre-flight: detect a stale fake-Supabase listener.
 *
 * The fake identity provider (port 54321) keeps one-shot invite and recovery
 * tokens in memory. A provider left over from a PREVIOUS run answers
 * /auth/v1/health with `fake-gotrue`, so the strict binder treats it as "our own
 * provider, already up" and silently reuses it — with every token consumed. Six
 * auth specs then fail and look like flakiness.
 *
 * This pre-flight runs once before any test and refuses to start when a provider
 * that is answering was not started by this process. It prints the exact command
 * to clear the port, so the failure is one clear message instead of six auth
 * errors.
 *
 * It is deliberately a Node script rather than part of playwright.config.mjs:
 * the config is evaluated in every worker, and this check must run exactly once.
 */
import { execFileSync } from "node:child_process";

import { FAKE_SUPABASE_PORT } from "./fakeSupabase.mjs";

const PORT = FAKE_SUPABASE_PORT;

function listenerPids() {
  const pids = new Set();
  try {
    if (process.platform === "win32") {
      const output = execFileSync(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          `(Get-NetTCPConnection -LocalPort ${PORT} -State Listen -ErrorAction SilentlyContinue).OwningProcess`,
        ],
        { encoding: "utf8", timeout: 10000 },
      );
      for (const line of output.split(/\r?\n/)) {
        const value = line.trim();
        if (/^\d+$/.test(value)) pids.add(value);
      }
      return [...pids];
    }
    const output = execFileSync("sh", ["-c", `lsof -ti tcp:${PORT} -sTCP:LISTEN 2>/dev/null || true`], {
      encoding: "utf8",
      timeout: 10000,
    });
    for (const line of output.split(/\r?\n/)) {
      const value = line.trim();
      if (/^\d+$/.test(value)) pids.add(value);
    }
  } catch (_) {
    // No shell or no tool: fall through to the health probe only.
  }
  return [...pids];
}

async function healthName() {
  try {
    const response = await fetch(`http://127.0.0.1:${PORT}/auth/v1/health`, {
      signal: AbortSignal.timeout(1500),
    });
    if (!response.ok) return null;
    const body = await response.json();
    return body?.name || null;
  } catch (_) {
    return null;
  }
}

export async function assertNoStaleFakeSupabase({ allowExisting = false } = {}) {
  const name = await healthName();
  const pids = listenerPids();

  if (!name && pids.length === 0) return { ok: true, status: "free" };

  // A non-provider process on the port is also fatal: our provider cannot bind.
  if (name !== "fake-gotrue") {
    const kill = pids.length
      ? `Stop-Process -Id ${pids.join(",")} -Force`
      : `Get-NetTCPConnection -LocalPort ${PORT} -State Listen | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }`;
    throw new Error(
      [
        `FATAL: port ${PORT} is held by a process that is not the fake Supabase provider (${name || "no health response"}).`,
        `PIDs: ${pids.join(", ") || "unknown"}`,
        "Stop it, then re-run:",
        `  ${kill}`,
      ].join("\n"),
    );
  }

  // Our provider is answering. Inside one Playwright run the first worker starts
  // it; anything before that is a leftover from a previous run.
  if (allowExisting) return { ok: true, status: "existing", pids };
  const kill = pids.length
    ? `Stop-Process -Id ${pids.join(",")} -Force`
    : `Get-NetTCPConnection -LocalPort ${PORT} -State Listen | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force }`;
  throw new Error(
    [
      `FATAL: a fake Supabase provider from a PREVIOUS run is still listening on 127.0.0.1:${PORT}.`,
      `Its one-shot invite/recovery tokens are already consumed, so the auth specs would fail.`,
      "Clear the port and start a fresh run:",
      `  ${kill}`,
      "Then:  npm run e2e",
    ].join("\n"),
  );
}

// Runnable directly: `node e2e/support/preflightFakeSupabase.mjs`
if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}` || process.argv[1]?.endsWith("preflightFakeSupabase.mjs")) {
  assertNoStaleFakeSupabase()
    .then((result) => {
      console.log(`fake Supabase pre-flight: ${result.status === "free" ? "port is free" : result.status}`);
    })
    .catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}

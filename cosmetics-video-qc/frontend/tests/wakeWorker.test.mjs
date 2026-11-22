import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { wakeWorker, wakeWorkerSafely } from "../src/lib/wakeWorker.js";
import { backendSpawnOptions } from "../src/lib/backendLauncher.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));

function tempBackend() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "wake-worker-"));
}

function fakeSpawn(calls) {
  return (command, args, options) => {
    calls.push({ command, args, options });
    return { pid: 4242, unref() {} };
  };
}

test("off does nothing", async () => {
  const calls = [];
  const result = await wakeWorker({
    env: { ON_DEMAND_WAKE: "off" },
    spawnImpl: fakeSpawn(calls),
  });
  assert.equal(result.started, false);
  assert.equal(result.reason, "disabled");
  assert.equal(calls.length, 0);
});

test("local spawns once with the idle-exit flag and holds the lock", async () => {
  const backend = tempBackend();
  const calls = [];
  const env = { ON_DEMAND_WAKE: "local", BACKEND_PYTHON: "python" };
  try {
    const first = await wakeWorker({
      env,
      backend,
      spawnImpl: fakeSpawn(calls),
      isPidAlive: () => true,
    });
    assert.equal(first.started, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].command, "python");
    assert.deepEqual(calls[0].args, ["-m", "worker.runner"]);
    assert.equal(calls[0].options.env.WORKER_IDLE_EXIT_SEC, "60");
    assert.equal(calls[0].options.detached, true);
    assert.equal(calls[0].options.windowsHide, true);

    const second = await wakeWorker({
      env,
      backend,
      spawnImpl: fakeSpawn(calls),
      isPidAlive: () => true,
    });
    assert.equal(second.started, false);
    assert.equal(calls.length, 1);
  } finally {
    fs.rmSync(backend, { recursive: true, force: true });
  }
});

test("local refuses on Vercel and creates no lock", async () => {
  const backend = tempBackend();
  const calls = [];
  try {
    const result = await wakeWorker({
      env: { ON_DEMAND_WAKE: "local", VERCEL: "1" },
      backend,
      spawnImpl: fakeSpawn(calls),
    });
    assert.equal(result.started, false);
    assert.match(result.reason, /Vercel/);
    assert.equal(calls.length, 0);
    assert.equal(fs.existsSync(path.join(backend, "data", "worker.wake.lock")), false);
  } finally {
    fs.rmSync(backend, { recursive: true, force: true });
  }
});

test("a stale lock is replaced", async () => {
  const backend = tempBackend();
  const lock = path.join(backend, "data", "worker.wake.lock");
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, JSON.stringify({ pid: 999999, startedAt: new Date().toISOString() }));
  const calls = [];
  try {
    const result = await wakeWorker({
      env: { ON_DEMAND_WAKE: "local" },
      backend,
      spawnImpl: fakeSpawn(calls),
      isPidAlive: () => false,
    });
    assert.equal(result.started, true);
    assert.equal(calls.length, 1);
  } finally {
    fs.rmSync(backend, { recursive: true, force: true });
  }
});

test("a lock left by an exited worker is replaced on the next wake", async () => {
  const backend = tempBackend();
  const child = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
  await once(child, "exit");
  const lock = path.join(backend, "data", "worker.wake.lock");
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, JSON.stringify({ pid: child.pid, startedAt: new Date().toISOString() }));
  const calls = [];
  try {
    const result = await wakeWorker({
      env: { ON_DEMAND_WAKE: "local" },
      backend,
      spawnImpl: fakeSpawn(calls),
    });
    assert.equal(result.started, true);
    assert.equal(calls.length, 1);
  } finally {
    fs.rmSync(backend, { recursive: true, force: true });
  }
});

test("the backend launcher spawn options hide the console window", () => {
  assert.equal(backendSpawnOptions().windowsHide, true);
});

test("fly starts the configured machine with a server-only bearer token", async () => {
  const calls = [];
  const result = await wakeWorker({
    env: {
      ON_DEMAND_WAKE: "fly",
      FLY_API_TOKEN: "super-secret-token",
      FLY_APP_NAME: "media-worker",
      FLY_WORKER_MACHINE_ID: "machine-123",
    },
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return { status: 202, text: async () => "{}" };
    },
  });
  assert.equal(result.started, true);
  assert.equal(result.provider, "fly");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.machines.dev/v1/apps/media-worker/machines/machine-123/start");
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.headers.Authorization, "Bearer super-secret-token");
});

test("fly treats an already-started machine as success", async () => {
  const result = await wakeWorker({
    env: {
      ON_DEMAND_WAKE: "fly",
      FLY_API_TOKEN: "token",
      FLY_APP_NAME: "app",
      FLY_WORKER_MACHINE_ID: "machine",
    },
    fetchImpl: async () => ({ status: 400, text: async () => '{"error":"machine is already started"}' }),
  });
  assert.equal(result.started, true);
  assert.equal(result.alreadyStarted, true);
});

test("fly 401/403/404 fail clearly and never echo the token", async () => {
  for (const status of [401, 403, 404]) {
    const token = `secret-token-${status}`;
    const warnings = [];
    const result = await wakeWorkerSafely({
      env: {
        ON_DEMAND_WAKE: "fly",
        FLY_API_TOKEN: token,
        FLY_APP_NAME: "app",
        FLY_WORKER_MACHINE_ID: "machine",
      },
      fetchImpl: async () => ({ status, text: async () => `{"error":"denied ${token}"}` }),
      logger: { warn: (message) => warnings.push(message) },
    });
    assert.equal(result.started, false, `status ${status}`);
    assert.equal(warnings.length, 1, `status ${status}`);
    assert.doesNotMatch(warnings[0], new RegExp(token), `status ${status} leaked the token`);
    assert.doesNotMatch(result.error, new RegExp(token), `status ${status} leaked the token`);
    assert.match(result.error, new RegExp(`HTTP ${status}`), `status ${status}`);
  }
});

test("fly retries once after a timeout and succeeds", async () => {
  let calls = 0;
  const result = await wakeWorker({
    env: {
      ON_DEMAND_WAKE: "fly",
      FLY_API_TOKEN: "token",
      FLY_APP_NAME: "app",
      FLY_WORKER_MACHINE_ID: "machine",
    },
    flyTimeoutMs: 10,
    retryDelayMs: 0,
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) {
        const error = new Error("The operation was aborted");
        error.name = "AbortError";
        throw error;
      }
      return { status: 200, text: async () => "{}" };
    },
  });
  assert.equal(result.started, true);
  assert.equal(calls, 2);
});

test("fly missing env makes no call and names the variables", async () => {
  let calls = 0;
  await assert.rejects(
    wakeWorker({
      env: { ON_DEMAND_WAKE: "fly" },
      fetchImpl: async () => {
        calls += 1;
        return { status: 200, text: async () => "{}" };
      },
    }),
    /missing FLY_API_TOKEN, FLY_APP_NAME, FLY_WORKER_MACHINE_ID/,
  );
  assert.equal(calls, 0);
});

test("a fresh heartbeat no longer suppresses the Fly start", async () => {
  // W3: the old rule short-circuited before the API call, which could leave a
  // queued job unwoken when the worker was in its final poll. Start is now
  // unconditional; Fly answers "already started" and that counts as success.
  let calls = 0;
  const result = await wakeWorker({
    env: {
      ON_DEMAND_WAKE: "fly",
      FLY_API_TOKEN: "token",
      FLY_APP_NAME: "app",
      FLY_WORKER_MACHINE_ID: "machine",
    },
    heartbeatFresh: true,
    fetchImpl: async () => {
      calls += 1;
      return { status: 400, text: async () => '{"error":"machine is already started"}' };
    },
  });
  assert.equal(calls, 1, "the API must be called even when the heartbeat is fresh");
  assert.equal(result.started, true);
  assert.equal(result.alreadyStarted, true);
});

test("a wake failure is persisted on the row and never throws", async () => {
  const recorded = [];
  const result = await wakeWorkerSafely({
    env: {
      ON_DEMAND_WAKE: "fly",
      FLY_API_TOKEN: "token",
      FLY_APP_NAME: "app",
      FLY_WORKER_MACHINE_ID: "machine",
    },
    source: "analyze",
    jobId: "job-1",
    fetchImpl: async () => ({ status: 403, text: async () => '{"error":"denied"}' }),
    wakeErrorWriter: async ({ message }) => recorded.push(message),
    logger: { warn: () => {} },
  });
  assert.equal(result.started, false);
  assert.equal(recorded.length, 1);
  assert.match(recorded[0], /HTTP 403/);
});

test("a failing wake-error writer is swallowed", async () => {
  const result = await wakeWorkerSafely({
    env: { ON_DEMAND_WAKE: "fly" },
    source: "analyze",
    jobId: "job-2",
    wakeErrorWriter: async () => {
      throw new Error("db down");
    },
    logger: { warn: () => {} },
  });
  assert.equal(result.started, false);
  assert.match(result.error, /not configured/);
});

test("a spawn failure never throws through the safe wrapper", async () => {
  const backend = tempBackend();
  const warnings = [];
  try {
    const result = await wakeWorkerSafely({
      env: { ON_DEMAND_WAKE: "local" },
      backend,
      spawnImpl: () => {
        throw new Error("spawn failed");
      },
      logger: { warn: (message) => warnings.push(message) },
    });
    assert.equal(result.started, false);
    assert.match(result.error, /spawn failed/);
    assert.equal(warnings.length, 1);
    assert.equal(fs.existsSync(path.join(backend, "data", "worker.wake.lock")), false);
  } finally {
    fs.rmSync(backend, { recursive: true, force: true });
  }
});

test("the queue routes wake after inserting the queue row", () => {
  const analyze = fs.readFileSync(path.join(HERE, "..", "src", "app", "api", "analyze", "route.js"), "utf8");
  const competitors = fs.readFileSync(path.join(HERE, "..", "src", "app", "api", "competitors", "route.js"), "utf8");
  const check = fs.readFileSync(path.join(HERE, "..", "src", "app", "api", "competitors", "check", "route.js"), "utf8");
  const ads = fs.readFileSync(path.join(HERE, "..", "src", "app", "api", "competitors", "ads", "route.js"), "utf8");

  assert.ok(analyze.indexOf("await wakeWorkerSafely(") > analyze.indexOf('from("analysis_jobs")'));
  assert.ok(competitors.indexOf("await wakeWorkerSafely(") > competitors.indexOf('from("scraper_runs")'));
  assert.ok(check.indexOf("await wakeWorkerSafely(") > check.indexOf('from("competitor_check_runs")'));
  assert.match(check, /source:\s*"competitors-check"/);
  assert.ok(check.indexOf('status: "failed"') > check.indexOf("await wakeWorkerSafely("));
  assert.ok(ads.indexOf("await wakeWorkerSafely(") > ads.indexOf('from("scraper_runs").insert'));

  assert.match(check, /wakeFailed:\s*true/);
  assert.match(check, /The check could not start because the worker is unavailable/);
  assert.doesNotMatch(check, /wake\.error/);
});

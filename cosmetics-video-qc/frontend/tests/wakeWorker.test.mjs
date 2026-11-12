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

test("fly throws not implemented but the safe wrapper does not", async () => {
  const env = { ON_DEMAND_WAKE: "fly" };
  await assert.rejects(wakeWorker({ env }), /not implemented/);
  const result = await wakeWorkerSafely({ env, logger: { warn() {} } });
  assert.equal(result.started, false);
  assert.match(result.error, /not implemented/);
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

test("both API routes wake after inserting the queue row", () => {
  const analyze = fs.readFileSync(path.join(HERE, "..", "src", "app", "api", "analyze", "route.js"), "utf8");
  const competitors = fs.readFileSync(path.join(HERE, "..", "src", "app", "api", "competitors", "route.js"), "utf8");

  assert.ok(analyze.indexOf("await wakeWorkerSafely(") > analyze.indexOf('from("analysis_jobs")'));
  assert.ok(competitors.indexOf("await wakeWorkerSafely(") > competitors.indexOf('from("scraper_runs")'));
});

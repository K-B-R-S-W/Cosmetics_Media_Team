/**
 * V2 on-demand worker wake hook.
 *
 * The frontend is hosted on Vercel, so the web app can never start a process in
 * production. OFF does nothing (the default); LOCAL starts the worker on this
 * machine; FLY is a clearly marked placeholder for the later hosting phase.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { backendDir } from "./backendLauncher.js";

const DEFAULT_IDLE_EXIT_SEC = "60";
const DEFAULT_TIMEOUT_MS = 1200;
const LOCK_STALE_MS = 5 * 60 * 1000;

function providerOf(env) {
  return String(env.ON_DEMAND_WAKE || "off").trim().toLowerCase();
}

function lockFileFor(backend, env) {
  return env.WORKER_WAKE_LOCK_FILE || path.join(backend, "data", "worker.wake.lock");
}

function pidIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function readLock(file, fsImpl) {
  try {
    const parsed = JSON.parse(fsImpl.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

function lockIsHeld(file, fsImpl, now, isAlive) {
  const lock = readLock(file, fsImpl);
  if (!lock) return false;
  if (Number.isInteger(lock.pid) && lock.pid > 0) return isAlive(lock.pid);
  const started = Date.parse(lock.startedAt || "");
  return Number.isFinite(started) && now - started < LOCK_STALE_MS;
}

function createLock(file, fsImpl, now) {
  fsImpl.mkdirSync(path.dirname(file), { recursive: true });
  let fd;
  try {
    fd = fsImpl.openSync(file, "wx");
  } catch (error) {
    if (error?.code === "EEXIST") return false;
    throw error;
  }
  try {
    fsImpl.writeFileSync(fd, JSON.stringify({ pid: null, startedAt: new Date(now).toISOString() }));
  } finally {
    fsImpl.closeSync(fd);
  }
  return true;
}

function writePid(file, pid, fsImpl, now) {
  if (!Number.isInteger(pid) || pid <= 0) return;
  try {
    fsImpl.writeFileSync(file, JSON.stringify({ pid, startedAt: new Date(now).toISOString() }));
  } catch {
    // The lock already exists; a missing pid only delays the next wake.
  }
}

function removeLock(file, fsImpl) {
  try {
    fsImpl.unlinkSync(file);
  } catch {
    // Already gone.
  }
}

function withTimeout(promise, timeoutMs) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("wake worker timed out")), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function startLocal(options) {
  const env = options.env || process.env;
  if (env.VERCEL) {
    return { started: false, provider: "local", reason: "Vercel cannot spawn the local worker" };
  }
  const backend = options.backend || backendDir();
  const fsImpl = options.fsImpl || fs;
  const spawnImpl = options.spawnImpl || spawn;
  const isAlive = options.isPidAlive || pidIsAlive;
  const now = options.now ?? Date.now();
  const file = lockFileFor(backend, env);

  if (lockIsHeld(file, fsImpl, now, isAlive)) {
    return { started: false, provider: "local", reason: "a worker wake is already in progress" };
  }
  if (fsImpl.existsSync?.(file)) removeLock(file, fsImpl);
  if (!createLock(file, fsImpl, now)) {
    return { started: false, provider: "local", reason: "a worker wake is already in progress" };
  }

  try {
    const child = spawnImpl(env.BACKEND_PYTHON || "python", ["-m", "worker.runner"], {
      cwd: backend,
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: {
        ...env,
        WORKER_IDLE_EXIT_SEC: env.WORKER_IDLE_EXIT_SEC || DEFAULT_IDLE_EXIT_SEC,
      },
    });
    writePid(file, child.pid, fsImpl, now);
    child.unref?.();
    return { started: true, provider: "local", pid: child.pid ?? null };
  } catch (error) {
    removeLock(file, fsImpl);
    throw error;
  }
}

async function startFly() {
  // TODO(fly): start a Fly Machine here (machine config, token handling and a
  // health wait belong to the later hosting phase). The local provider is the only
  // supported mode until then.
  throw new Error("not implemented: fly wake provider (TODO)");
}

export async function wakeWorker(options = {}) {
  const env = options.env || process.env;
  const provider = providerOf(env);
  if (provider === "off") return { started: false, provider, reason: "disabled" };
  if (provider === "fly") return await startFly();
  if (provider !== "local") throw new Error(`unknown ON_DEMAND_WAKE provider: ${provider}`);
  return await withTimeout(
    startLocal({ ...options, env }),
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );
}

export async function wakeWorkerSafely(options = {}) {
  const logger = options.logger || console;
  const env = options.env || process.env;
  try {
    return await wakeWorker(options);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.warn?.(`on-demand worker wake failed: ${message}`);
    return { started: false, provider: providerOf(env), error: message };
  }
}

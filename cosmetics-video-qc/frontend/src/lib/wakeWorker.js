/**
 * V2/V4 on-demand worker wake hook.
 *
 * The frontend is hosted on Vercel, so the web app can never start a process in
 * production. OFF does nothing (the default), LOCAL starts the worker on this
 * machine, and FLY starts the pre-created Fly Machine with a server-only token.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { backendDir } from "./backendLauncher.js";
import { onDemandWakeProvider } from "./onDemandWorker.js";

const DEFAULT_IDLE_EXIT_SEC = "60";
const DEFAULT_TIMEOUT_MS = 1200;
const FLY_TIMEOUT_MS = 3000;
const FLY_RETRY_DELAY_MS = 150;
const FLY_API_BASE = "https://api.machines.dev";
const LOCK_STALE_MS = 5 * 60 * 1000;

function providerOf(env) {
  return onDemandWakeProvider(env);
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

function flyConfig(env) {
  const token = String(env.FLY_API_TOKEN || "").trim();
  const app = String(env.FLY_APP_NAME || "").trim();
  const machine = String(env.FLY_WORKER_MACHINE_ID || "").trim();
  const missing = [];
  if (!token) missing.push("FLY_API_TOKEN");
  if (!app) missing.push("FLY_APP_NAME");
  if (!machine) missing.push("FLY_WORKER_MACHINE_ID");
  return { token, app, machine, missing };
}

function redactToken(text, token) {
  if (!token) return text;
  return String(text).split(token).join("[redacted]");
}

function flyError(message, { status = null, retryable = true } = {}) {
  const error = new Error(message);
  error.flyStatus = status;
  error.flyRetryable = retryable;
  return error;
}

function isAlreadyStartedResponse(status, bodyText) {
  if (status !== 400 && status !== 409 && status !== 422) return false;
  return /already|running|started|not stopped|stopped state/i.test(bodyText);
}

async function postFlyStart({ app, machine, token, fetchImpl, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const url = `${FLY_API_BASE}/v1/apps/${encodeURIComponent(app)}/machines/${encodeURIComponent(machine)}/start`;
  try {
    return await fetchImpl(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: "{}",
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function startFly(options = {}) {
  const env = options.env || process.env;
  const { token, app, machine, missing } = flyConfig(env);
  if (missing.length) {
    throw flyError(`Fly wake is not configured: missing ${missing.join(", ")}`, { retryable: false });
  }

  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw flyError("Fly wake needs a fetch implementation", { retryable: false });
  }
  const timeoutMs = options.flyTimeoutMs ?? options.timeoutMs ?? FLY_TIMEOUT_MS;
  const retryDelayMs = options.retryDelayMs ?? FLY_RETRY_DELAY_MS;
  let lastError = null;

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const response = await postFlyStart({ app, machine, token, fetchImpl, timeoutMs });
      const status = Number(response?.status) || 0;
      let bodyText = "";
      try {
        bodyText = await response.text();
      } catch {
        bodyText = "";
      }

      if (status >= 200 && status < 300) {
        return { started: true, provider: "fly", status, alreadyStarted: false };
      }
      if (status === 401 || status === 403) {
        throw flyError(redactToken(`Fly API rejected the token (HTTP ${status})`, token), {
          status,
          retryable: false,
        });
      }
      if (status === 404) {
        throw flyError("Fly app or worker machine was not found (HTTP 404)", {
          status,
          retryable: false,
        });
      }
      if (isAlreadyStartedResponse(status, bodyText)) {
        return { started: true, provider: "fly", status, alreadyStarted: true };
      }
      throw flyError(
        redactToken(`Fly start failed (HTTP ${status})${bodyText ? `: ${bodyText.slice(0, 200)}` : ""}`, token),
        { status, retryable: status === 408 || status >= 500 },
      );
    } catch (error) {
      lastError = error;
      if (error?.flyRetryable === false || attempt === 2) break;
      await sleep(retryDelayMs);
    }
  }

  throw lastError || flyError("Fly start failed");
}

export async function wakeWorker(options = {}) {
  const env = options.env || process.env;
  const provider = providerOf(env);
  if (provider === "off") return { started: false, provider, reason: "disabled" };
  if (provider === "fly") return await startFly({ ...options, env });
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
    const result = { started: false, provider: providerOf(env), error: message };
    // W3: persist the failure so the UI can offer "start the worker manually"
    // instead of the job sitting queued with no explanation. Never throws.
    await persistWakeError({ ...options, env, message, logger });
    return result;
  }
}

/**
 * Record a wake failure on the queued row. `wakeErrorWriter` is injectable so a
 * unit test needs no database; the routes pass one bound to the service-role
 * client. A write failure is logged and swallowed: waking is best-effort and
 * must never break the submit response.
 */
export async function persistWakeError(options = {}) {
  const writer = options.wakeErrorWriter;
  if (typeof writer !== "function") return false;
  try {
    await writer({ source: options.source ?? null, jobId: options.jobId ?? null, message: options.message ?? "" });
    return true;
  } catch (error) {
    const logger = options.logger || console;
    logger.warn?.(`could not record the wake failure: ${error instanceof Error ? error.message : error}`);
    return false;
  }
}

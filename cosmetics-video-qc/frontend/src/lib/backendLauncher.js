/**
 * P6 — start a detached backend module from a Next.js route.
 *
 * The same helper is used by the ad check and by "Scan Trends Now", so both buttons
 * start the work the same way and neither runs a long scrape inside the web request.
 * On Vercel there is no local backend, so the caller gets a clear reason instead of a
 * half-started run.
 */
import { spawn } from "child_process";
import path from "path";
import fs from "fs";

export function backendDir() {
  const candidates = [
    path.resolve(process.cwd(), "../backend"),
    path.resolve(process.cwd(), "backend"),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0];
}

export function backendSpawnOptions() {
  return {
    cwd: backendDir(),
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  };
}

export function launchBackend(moduleName, args = []) {
  if (process.env.VERCEL) {
    return { launched: false, reason: "The local backend is required to run a scan" };
  }
  try {
    const python = process.env.BACKEND_PYTHON || "python";
    const child = spawn(python, ["-m", moduleName, ...args], backendSpawnOptions());
    child.unref();
    return { launched: true, pid: child.pid ?? null };
  } catch (error) {
    return { launched: false, reason: error.message };
  }
}

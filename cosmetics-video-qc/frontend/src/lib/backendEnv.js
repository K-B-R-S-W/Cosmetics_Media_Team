/**
 * P6 — read the backend's real settings without exposing values.
 *
 * The Next.js server does not load backend/.env, but the scheduler reads its weekday and
 * hour from that file. This helper returns only the names the caller asks for, so the
 * Organic Feed can print the true schedule and never a hardcoded guess.
 */
import fs from "fs";
import path from "path";

export function getBackendEnvPath() {
  const candidates = [
    path.resolve(process.cwd(), "../backend/.env"),
    path.resolve(process.cwd(), "backend/.env"),
    path.resolve(process.cwd(), ".env"),
  ];
  return candidates.find((candidate) => {
    try {
      return fs.existsSync(candidate);
    } catch (_) {
      return false;
    }
  }) || candidates[0];
}

export function readBackendEnv(names = []) {
  const wanted = new Set(names);
  const values = {};
  const file = getBackendEnvPath();
  try {
    if (fs.existsSync(file)) {
      const text = fs.readFileSync(file, "utf8");
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const equals = trimmed.indexOf("=");
        if (equals === -1) continue;
        const key = trimmed.slice(0, equals).trim();
        if (!wanted.has(key)) continue;
        values[key] = trimmed
          .slice(equals + 1)
          .trim()
          .replace(/^["']|["']$/g, "");
      }
    }
  } catch (_) {
    // A missing or unreadable file simply leaves the defaults in place.
  }
  for (const name of names) {
    if (!values[name] && process.env[name]) values[name] = process.env[name];
  }
  return values;
}

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

/**
 * R2-4 guard: an API JSON body must never echo a caught error's `.message`.
 * Deliberate 4xx text written by us is allowed; upstream/exception text is not.
 *
 * Allowlisted files must be added here WITH a comment explaining why the text
 * is safe (for example a fixed message that happens to live in a `.message`
 * property of a validation object, not in a caught error).
 */
const ALLOWLIST = new Map([
  // `invalid.message` is our own validation text (name/field/platform included),
  // not a caught error: the route has already rejected the request with 400.
  ["src/app/api/settings/competitors/route.js", "validation summary"],
]);

function collectRouteFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const url = new URL(`${entry.name}${entry.isDirectory() ? "/" : ""}`, dir);
    if (entry.isDirectory()) collectRouteFiles(url, out);
    else if (entry.name === "route.js") out.push(url);
  }
  return out;
}

const LEAK_PATTERNS = [
  /error:\s*[A-Za-z_$][\w$]*\.message\b/,
  /error:\s*`[^`]*\$\{[^}]*\.message\b[^`]*`/,
  /error:\s*`[^`]*\$\{[^}]*\?[^}]*\.message\b[^`]*`/,
  // Any interpolated identifier that looks like an error object, even without
  // `.message` (for example `${loaded.error}` or `${countResult.error}`).
  /error:\s*`[^`]*\$\{[^}]*(?:err|error)[^}]*\}[^`]*`/i,
  /error:\s*String\([^)]*(?:err|error)[^)]*\)/i,
];

test("R2-4 API responses never echo a caught error message", () => {
  const root = new URL("../src/app/api/", import.meta.url);
  const violations = [];
  for (const file of collectRouteFiles(root)) {
    const relative = new URL(file).pathname.split("/frontend/")[1] || file.pathname;
    if (ALLOWLIST.has(relative)) continue;
    const source = fs.readFileSync(file, "utf8");
    source.split(/\r?\n/).forEach((line, index) => {
      if (LEAK_PATTERNS.some((pattern) => pattern.test(line))) {
        violations.push(`${relative}:${index + 1}: ${line.trim()}`);
      }
    });
  }
  assert.deepEqual(violations, []);
});

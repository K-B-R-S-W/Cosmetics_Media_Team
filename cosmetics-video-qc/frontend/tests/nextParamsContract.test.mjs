import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Next 15+ hands route handlers `params` as a Promise. Every dynamic route must
// await it; reading it synchronously yields a Promise object and an
// "Invalid ... id" 400 in production. This is a source-level contract test so it
// runs without a server, a database, or any Supabase credentials.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const DYNAMIC_ROUTES = [
  "src/app/api/analyze/[jobId]/cancel/route.js",
  "src/app/api/analyze/[jobId]/report/route.js",
  "src/app/api/analyze/[jobId]/report/pdf/route.js",
  "src/app/api/analyze/[jobId]/status/route.js",
  "src/app/api/competitors/ads/[id]/route.js",
  "src/app/api/competitors/check/[runId]/route.js",
  "src/app/api/competitors/posts/[postId]/history/route.js",
  "src/app/api/competitors/reports/[reportId]/route.js",
  "src/app/api/competitors/reports/[reportId]/pdf/route.js",
  "src/app/api/settings/competitors/[id]/route.js",
];

/** Drops comments and strings so regexes only see executable code. */
function codeOnly(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1 ")
    .replace(/`(?:\\[\s\S]|[^`\\])*`/g, "``")
    .replace(/"(?:\\[\s\S]|[^"\\])*"/g, '""')
    .replace(/'(?:\\[\s\S]|[^'\\])*'/g, "''");
}

for (const rel of DYNAMIC_ROUTES) {
  test(`${rel} awaits params`, () => {
    const source = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const code = codeOnly(source);

    assert.match(
      code,
      /\{[^}]*\bparams\b[^}]*\}|context\b/,
      "handler must accept a params/context argument"
    );
    assert.match(
      code,
      /await\s+(?:context\s*\?\s*\.\s*params|params)\b|context\s*\?\s*\.\s*params\s*\?[^\n]*await/s,
      `must await params`
    );
    // A route may bind the awaited value to a local (`const params = ... await
    // context.params`); reading that local is fine. Only a direct, un-awaited
    // read of the request prop is a bug.
    const bindsAwaitedLocal = /(?:const|let|var)\s+params\s*=\s*[^;\n]*await/.test(code);
    if (!bindsAwaitedLocal) {
      assert.doesNotMatch(
        code,
        /(?<!await\s)(?<![?\s.])params\s*\??\.\s*(?:jobId|reportId|runId|postId|id)\b/,
        "must not read params.<key> without awaiting the Promise first"
      );
    }
  });
}

test("the competitor report page unwraps params before use", () => {
  const rel = "src/app/competitors/report/[id]/page.jsx";
  const code = codeOnly(fs.readFileSync(path.join(ROOT, rel), "utf8"));
  assert.match(
    code,
    /Promise\.resolve\(\s*params\s*\)|await\s+params\b/,
    "a page receives params as a Promise and must resolve it"
  );
});

test("no page reads searchParams synchronously", () => {
  const appDir = path.join(ROOT, "src/app");
  const offenders = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(jsx|js)$/.test(entry.name) && entry.name === "page.jsx") {
        const code = codeOnly(fs.readFileSync(full, "utf8"));
        // Only the page-prop form matters: a bare `searchParams.<key>` read.
        // Locals such as `const searchParams = useSearchParams()` are already
        // client-side hooks and are not Next's async page prop.
        const isHookLocal = /(?:const|let|var)\s+searchParams\s*=/.test(code);
        if (!isHookLocal && /(?<!await\s)searchParams\s*\.\s*\w+/.test(code)) {
          offenders.push(path.relative(ROOT, full));
        }
      }
    }
  };
  walk(appDir);
  assert.deepEqual(offenders, [], `pages reading searchParams synchronously: ${offenders.join(", ")}`);
});

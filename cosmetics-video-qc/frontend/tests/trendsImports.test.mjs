/**
 * Static import guard for the Trends frontend tree.
 *
 * Mirrors tests/productIntelImports.test.mjs: a Trends file may import only from
 * the Trends tree, the shared lib helpers it is allowed to reuse, node/next/react
 * packages, and the icon set. It may never reach into another page's components.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TRENDS_TREES = [
  path.join(ROOT, "src", "app", "trends"),
  path.join(ROOT, "src", "lib", "trends"),
];

const ALLOWED_PACKAGES = new Set([
  "react",
  "next",
  "next/link",
  "next/navigation",
  "lucide-react",
  "node:fs",
  "node:path",
  "node:crypto",
  "node:url",
]);

const ALLOWED_LIB = new Set([
  "@/lib/dialogA11y",
  "@/lib/apiError",
  "@/lib/supabaseAuthServer",
  "@/lib/supabaseServer",
  "@/lib/s3Server",
  "@/lib/competitorSchedule",
  "@/lib/trends",
]);

const IMPORT_RE = /(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g;

/**
 * The two shared lib modules a Trends job is allowed to reach, by relative path.
 *
 * STEP 1 makes a Trends scan an ordinary queued job on the one Fly worker, so
 * `lib/trends/queue.js` must use the SAME scope-key builder as the competitor
 * routes and the SAME wake hook as Analyzer / Competitor Intel / Product Intel.
 * Reimplementing either inside Trends would let the two drift. These are shared
 * server helpers, not another page's components, so they are whitelisted here
 * rather than weakening the "only your own tree" rule for everything else.
 */
const ALLOWED_RELATIVE_OUTSIDE = new Set([
  path.join(ROOT, "src", "lib", "runScope.js"),
  path.join(ROOT, "src", "lib", "wakeWorker.js"),
  // The stale Trends re-wake is the SAME guard Analyzer / Competitor Intel /
  // Product Intel use. Reimplementing the attempt store, the stale rule or the
  // heartbeat read inside Trends would let the three drift.
  path.join(ROOT, "src", "lib", "staleQueueWake.js"),
  path.join(ROOT, "src", "lib", "wakeAttemptStore.js"),
  path.join(ROOT, "src", "lib", "workerHeartbeat.js"),
]);

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

function importsOf(file) {
  const source = fs.readFileSync(file, "utf8");
  const found = [];
  for (const match of source.matchAll(IMPORT_RE)) {
    found.push(match[1]);
  }
  return found;
}

test("the Trends trees exist and have files", () => {
  const files = TRENDS_TREES.flatMap(walk);
  assert.ok(files.length > 0, "expected Trends files to be present");
});

test("no Trends file imports another page's components", () => {
  const files = TRENDS_TREES.flatMap(walk).filter((file) => /\.(js|jsx)$/.test(file));
  const violations = [];
  for (const file of files) {
    for (const specifier of importsOf(file)) {
      if (specifier.startsWith(".")) {
        const resolved = path.resolve(path.dirname(file), specifier);
        const inside = TRENDS_TREES.some((tree) => resolved.startsWith(tree));
        const sharedAllowed =
          ALLOWED_RELATIVE_OUTSIDE.has(resolved) || ALLOWED_RELATIVE_OUTSIDE.has(`${resolved}.js`);
        if (!inside && !sharedAllowed) violations.push(`${path.relative(ROOT, file)} -> ${specifier}`);
        continue;
      }
      if (specifier.startsWith("@/")) {
        const allowed = [...ALLOWED_LIB].some(
          (prefix) => specifier === prefix || specifier.startsWith(`${prefix}/`),
        );
        if (!allowed) violations.push(`${path.relative(ROOT, file)} -> ${specifier}`);
        continue;
      }
      if (!ALLOWED_PACKAGES.has(specifier)) {
        violations.push(`${path.relative(ROOT, file)} -> ${specifier}`);
      }
    }
  }
  assert.deepEqual(violations, []);
});

test("Trends pages never import a competitor or product-intel component", () => {
  const files = TRENDS_TREES.flatMap(walk).filter((file) => /\.(js|jsx)$/.test(file));
  for (const file of files) {
    for (const specifier of importsOf(file)) {
      assert.equal(specifier.includes("competitors/"), false, `${file} imports ${specifier}`);
      assert.equal(specifier.includes("product-intel/"), false, `${file} imports ${specifier}`);
    }
  }
});

test("lib/trends has no React import (pure helpers stay pure)", () => {
  const files = walk(path.join(ROOT, "src", "lib", "trends"));
  for (const file of files) {
    assert.equal(importsOf(file).includes("react"), false, `${file} imports react`);
  }
});

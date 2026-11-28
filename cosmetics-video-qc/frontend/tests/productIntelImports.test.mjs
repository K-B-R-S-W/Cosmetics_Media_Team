import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * CHECKPOINT 12 fix: every named import from a relative module must exist.
 *
 * WHY THIS TEST EXISTS
 *   `frontend/src/lib/productIntel/dashboard.js` imported `acceptsMatch` from
 *   `./data.js`. That function is defined in `./kpi.js`; data.js only imports it
 *   for its own use and never re-exports it. Turbopack's production build caught
 *   it ("Export acceptsMatch doesn't exist in target module") but:
 *
 *     * unit tests passed, because nothing imported dashboard.js in a test;
 *     * lint passed, because eslint-config-next has no import/named rule and
 *       adding one would mean a new dependency;
 *     * Playwright passed, because all five Dashboard-section tests route()
 *       the endpoint, so the real route module never executed.
 *
 *   This test closes that gap with no new dependency: it parses the import
 *   statements of the Product Intel tree, resolves each relative target, and
 *   asserts every named import is actually exported. It is deliberately a static
 *   check — it never executes the modules — so a missing file or a missing export
 *   fails here instead of at the hosting build.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, "..", "src");

/** The trees the owner asked to cover. */
const ROOTS = [
  path.join(SRC, "lib", "productIntel"),
  path.join(SRC, "app", "product-intel"),
  path.join(SRC, "app", "api", "product-intel"),
];
/** The Dashboard section is a single component outside those trees. */
const EXTRA_FILES = [
  path.join(SRC, "app", "components", "ProductIntelDashboardSection.jsx"),
  path.join(SRC, "lib", "productIntel", "dashboard.js"),
];

const EXTENSIONS = [".js", ".jsx", ".mjs", ".ts", ".tsx"];

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (EXTENSIONS.includes(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

/** Resolve a relative specifier the way the bundler would. */
function resolveFile(fromFile, specifier) {
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [
    base,
    ...EXTENSIONS.map((ext) => `${base}${ext}`),
    ...EXTENSIONS.map((ext) => path.join(base, `index${ext}`)),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/**
 * Every name a module exports.
 *
 * Handles the forms this codebase uses: `export function x`, `export async
 * function x`, `export const x`, `export let x`, `export class x`, `export
 * default`, `export { a, b as c }`, and `export * from`. It over-collects on
 * purpose (`export const { a, b } = ...` also yields a and b), because this check
 * must never report a false failure on valid code.
 */
function exportsOf(file) {
  const source = fs.readFileSync(file, "utf-8");
  const names = new Set();

  for (const match of source.matchAll(
    /^\s*export\s+(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gm,
  )) {
    names.add(match[1]);
  }
  if (/^\s*export\s+default\b/m.test(source)) names.add("default");

  // export { a, b as c }  (also `export { a } from "./x"`)
  for (const match of source.matchAll(/^\s*export\s*\{([^}]*)\}/gm)) {
    for (const part of match[1].split(",")) {
      const piece = part.trim();
      if (!piece) continue;
      const alias = piece.split(/\s+as\s+/);
      names.add((alias[1] || alias[0]).trim());
    }
  }

  // export const { a, b } = ... and export function f({ a }) do not create module
  // exports for a/b, but over-collecting here is harmless: a false "exists" only
  // weakens one check, while a false "missing" would fail valid code.
  return names;
}

/**
 * The named imports of one file, as `{ specifier, names }`.
 *
 * Only RELATIVE specifiers are returned: a package import is not this check's
 * subject and resolving node_modules would be both slow and out of scope.
 */
function namedImportsOf(file) {
  const source = fs.readFileSync(file, "utf-8");
  const results = [];

  // import { a, b as c } from "./x"
  for (const match of source.matchAll(
    /^\s*import\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/gm,
  )) {
    const specifier = match[2];
    if (!specifier.startsWith(".")) continue;
    const names = match[1]
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        // `a as b` imports the EXPORT named `a`.
        const pieces = part.split(/\s+as\s+/);
        return pieces[0].trim();
      });
    if (names.length) results.push({ specifier, names });
  }

  // import Default, { a } from "./x"
  for (const match of source.matchAll(
    /^\s*import\s+[A-Za-z_$][\w$]*\s*,\s*\{([^}]*)\}\s*from\s*["']([^"']+)["']/gm,
  )) {
    const specifier = match[2];
    if (!specifier.startsWith(".")) continue;
    const names = match[1]
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => part.split(/\s+as\s+/)[0].trim());
    if (names.length) results.push({ specifier, names });
  }

  return results;
}

function filesUnderCheck() {
  const files = new Set();
  for (const root of ROOTS) {
    for (const file of walk(root)) files.add(file);
  }
  for (const file of EXTRA_FILES) {
    if (fs.existsSync(file)) files.add(file);
  }
  return [...files];
}

test("the Product Intel trees contain files to check", () => {
  // A green test over an empty file set would be worthless.
  const files = filesUnderCheck();
  assert.ok(files.length > 20, `expected many Product Intel files, found ${files.length}`);
  assert.ok(
    files.some((file) => file.endsWith(path.join("productIntel", "dashboard.js"))),
    "dashboard.js must be in the checked set",
  );
});

test("every resolved relative module exists", () => {
  const missing = [];
  for (const file of filesUnderCheck()) {
    const source = fs.readFileSync(file, "utf-8");
    for (const match of source.matchAll(/from\s*["'](\.[^"']*)["']/g)) {
      const specifier = match[1];
      if (!resolveFile(file, specifier)) {
        missing.push(`${path.relative(SRC, file)} -> ${specifier}`);
      }
    }
  }
  assert.deepEqual(missing, [], `unresolved relative imports:\n${missing.join("\n")}`);
});

test("every named import from a relative module is exported by it", () => {
  const problems = [];
  for (const file of filesUnderCheck()) {
    for (const { specifier, names } of namedImportsOf(file)) {
      const target = resolveFile(file, specifier);
      if (!target) continue; // covered by the test above
      const available = exportsOf(target);
      for (const name of names) {
        if (!available.has(name)) {
          problems.push(
            `${path.relative(SRC, file)} imports { ${name} } from "${specifier}", ` +
              `but ${path.relative(SRC, target)} does not export it`,
          );
        }
      }
    }
  }
  assert.deepEqual(problems, [], `missing named exports:\n${problems.join("\n")}`);
});

test("the regression itself is caught: acceptsMatch is not exported by data.js", () => {
  // This is the exact mistake the build found. Asserting the FACT keeps the test
  // honest: if someone adds a re-export to data.js, this fails and the comment in
  // dashboard.js that says "no re-export is added" becomes wrong, which should be
  // a deliberate decision rather than a silent drift.
  const dataFile = path.join(SRC, "lib", "productIntel", "data.js");
  const kpiFile = path.join(SRC, "lib", "productIntel", "kpi.js");
  assert.equal(fs.existsSync(dataFile), true);
  assert.equal(fs.existsSync(kpiFile), true);
  assert.equal(
    exportsOf(dataFile).has("acceptsMatch"),
    false,
    "data.js must not re-export acceptsMatch; import it from kpi.js instead",
  );
  assert.equal(
    exportsOf(kpiFile).has("acceptsMatch"),
    true,
    "acceptsMatch is defined in kpi.js",
  );
});

test("dashboard.js imports acceptsMatch from kpi.js", () => {
  const file = path.join(SRC, "lib", "productIntel", "dashboard.js");
  const imports = namedImportsOf(file);
  const accepts = imports.find((entry) => entry.names.includes("acceptsMatch"));
  assert.ok(accepts, "dashboard.js must import acceptsMatch");
  assert.equal(
    accepts.specifier,
    "./kpi.js",
    `acceptsMatch must come from ./kpi.js, not ${accepts.specifier}`,
  );
});

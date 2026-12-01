import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * CHECKPOINT 13 D15.1c (second half): every snapshot kind string used in code
 * must be allowed by a migration's CHECK, or must use a table with no CHECK.
 *
 * WHY THIS EXISTS
 *   CHECKPOINT 12 G used `writeSnapshot(supabase, "dashboard_section", ...)`
 *   against `product_intel_snapshots`, whose kind CHECK (migration 040) lists only
 *   'overview' and 'brand_presence'. Nothing failed at build, lint or unit-test
 *   time: the rejection only happened in the real database, at request time, and
 *   was swallowed by the route's catch. This test reads the migrations and the
 *   source statically, so adding a kind without widening the CHECK fails here.
 *
 * HOW IT DECIDES
 *   The snapshot helpers in `snapshots.js` own the routing:
 *     * PRICE_SNAPSHOT_KIND -> PRICE_TABLE (migration 043), which has no kind column
 *     * everything else     -> product_intel_snapshots, which HAS a CHECK
 *   Every kind literal in the repo is collected, then checked against the kinds
 *   the migrations actually allow. A kind that is not in any CHECK and is not
 *   routed to a CHECK-free table fails the test.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const SRC = path.join(ROOT, "src");
const DB = path.resolve(ROOT, "..", "backend", "db");

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(jsx?|mjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** The kinds a migration's CHECK allows for product_intel_snapshots. */
function allowedSnapshotKinds() {
  const allowed = new Set();
  const files = fs
    .readdirSync(DB)
    .filter((name) => /^migration_\d+.*\.sql$/.test(name) && !name.includes("_down"));

  for (const file of files) {
    const sql = fs.readFileSync(path.join(DB, file), "utf-8");
    // Only statements that add or declare the snapshot kind CHECK matter.
    if (!/product_intel_snapshots/.test(sql)) continue;
    for (const match of sql.matchAll(/kind\s+IN\s*\(([^)]*)\)/gi)) {
      for (const piece of match[1].split(",")) {
        const value = piece.trim().replace(/^'|'$/g, "");
        if (value) allowed.add(value);
      }
    }
  }
  return allowed;
}

/**
 * Every snapshot kind literal passed to the snapshot helpers.
 *
 * The scan is deliberately narrow. A bare `kind: "x"` occurs all over the app for
 * unrelated reasons (an event `kind`, a competitor `kind`), so only these forms
 * count:
 *   readThroughSnapshot(supabase, { kind: "x", ... })   -- object literal form
 *   getSnapshot(supabase, "x", ...)                     -- positional form
 *   writeSnapshot(supabase, "x", ...)                   -- positional form
 */
function usedSnapshotKinds() {
  const used = new Map(); // kind -> file (first sighting)
  for (const file of walk(SRC)) {
    const source = fs.readFileSync(file, "utf-8");

    // Positional: getSnapshot(...) / writeSnapshot(...) with a string literal
    // as the second argument.
    for (const match of source.matchAll(
      /(?:getSnapshot|writeSnapshot)\(\s*[^,)]+,\s*["']([a-z_]+)["']/g,
    )) {
      if (!used.has(match[1])) used.set(match[1], path.relative(SRC, file));
    }

    // Object form: readThroughSnapshot(<client>, { ... kind: "x" ... }).
    // Only the FIRST object after the call is inspected, so an unrelated `kind`
    // in a later statement cannot be attributed to the helper.
    for (const match of source.matchAll(/readThroughSnapshot\(\s*[^,]+,\s*\{/g)) {
      const start = match.index + match[0].length;
      // Walk to the matching close brace so a nested object cannot end the block.
      let depth = 1;
      let index = start;
      while (index < source.length && depth > 0) {
        const char = source[index];
        if (char === "{") depth += 1;
        else if (char === "}") depth -= 1;
        index += 1;
      }
      const block = source.slice(start, index);
      const kindMatch = block.match(/kind:\s*["']([a-z_]+)["']/);
      if (kindMatch && !used.has(kindMatch[1])) {
        used.set(kindMatch[1], path.relative(SRC, file));
      }
    }
  }
  return used;
}

/** The kind routed to the CHECK-free price table. */
function priceSnapshotKind() {
  const file = path.join(SRC, "lib", "productIntel", "snapshots.js");
  const source = fs.readFileSync(file, "utf-8");
  const match = source.match(/PRICE_SNAPSHOT_KIND\s*=\s*["']([a-z_]+)["']/);
  return match ? match[1] : null;
}

/**
 * The kinds the STORAGE registry marks as in-process ("memory").
 *
 * A memory kind is never written to a table, so no CHECK can reject it and it
 * needs no migration. Reading the registry from source (rather than trusting a
 * list here) keeps this test honest: a kind that claims to be memory must
 * actually be declared as such in the one place the write path consults.
 */
function memorySnapshotKinds() {
  const file = path.join(SRC, "lib", "productIntel", "snapshots.js");
  const source = fs.readFileSync(file, "utf-8");
  const block = source.match(/const STORAGE\s*=\s*\{([\s\S]*?)\n\};/);
  if (!block) return new Set();
  const kinds = new Set();
  for (const match of block[1].matchAll(/([a-z_]+|\[PRICE_SNAPSHOT_KIND\])\s*:\s*"memory"/g)) {
    kinds.add(match[1]);
  }
  return kinds;
}

test("the migrations declare at least the two original snapshot kinds", () => {
  const allowed = allowedSnapshotKinds();
  assert.ok(allowed.has("overview"), "migration 040 allows overview");
  assert.ok(allowed.has("brand_presence"), "migration 040 allows brand_presence");
});

test("every snapshot kind used in code is stored somewhere real", () => {
  const allowed = allowedSnapshotKinds();
  const priceKind = priceSnapshotKind();
  const inMemory = memorySnapshotKinds();
  assert.ok(priceKind, "snapshots.js must name the price snapshot kind");

  const problems = [];
  for (const [kind, file] of usedSnapshotKinds()) {
    if (kind === priceKind) continue; // routes to product_intel_price_snapshots (no kind column)
    // A memory kind never reaches a table, so no CHECK applies to it. It is
    // still required to be DECLARED in the storage registry, which is the only
    // thing the write path consults, so a typo cannot silently fall through to
    // the CHECK-constrained table.
    if (inMemory.has(kind)) continue;
    if (!allowed.has(kind)) {
      problems.push(
        `${file} uses snapshot kind "${kind}", but no migration CHECK allows it ` +
          `and STORAGE does not mark it "memory" ` +
          `(allowed: ${[...allowed].sort().join(", ") || "none"}; ` +
          `memory: ${[...inMemory].sort().join(", ") || "none"})`,
      );
    }
  }
  assert.deepEqual(problems, [], `unallowed snapshot kinds:\n${problems.join("\n")}`);
});

test("the STORAGE registry covers every kind the routes actually use", () => {
  // The counterpart of the test above: a kind that is neither in a migration
  // CHECK nor in STORAGE would silently recompute forever, which is exactly the
  // egress defect this checkpoint fixes. This asserts the registry is explicit
  // rather than relying on `STORAGE[kind]` being undefined and reading as
  // "table".
  const file = path.join(SRC, "lib", "productIntel", "snapshots.js");
  const source = fs.readFileSync(file, "utf-8");
  const block = source.match(/const STORAGE\s*=\s*\{([\s\S]*?)\n\};/);
  assert.ok(block, "snapshots.js must declare the STORAGE registry");
  const declared = new Set(
    [...block[1].matchAll(/([a-z_]+)\s*:\s*"(?:table|price_table|memory)"/g)].map((m) => m[1]),
  );
  declared.add("prices_rows"); // declared via [PRICE_SNAPSHOT_KIND]

  const missing = [...usedSnapshotKinds().keys()].filter((kind) => !declared.has(kind));
  assert.deepEqual(missing, [], `kinds used but not declared in STORAGE: ${missing.join(", ")}`);
});

test("dashboard_section is allowed by the written migration 049 (not applied)", () => {
  // 049 is written but deliberately NOT applied. This test proves the file that
  // fixes the CHECK actually lists the kind the route uses, so applying it later
  // is a value change with no surprises.
  const file = path.join(DB, "migration_049_product_intel_snapshot_kind.sql");
  assert.equal(fs.existsSync(file), true, "migration 049 must exist (written, not applied)");
  const sql = fs.readFileSync(file, "utf-8");
  assert.match(
    sql,
    /CHECK\s*\(\s*kind\s+IN\s*\(\s*'overview'\s*,\s*'brand_presence'\s*,\s*'dashboard_section'\s*\)\s*\)/,
    "049 must widen the CHECK to include dashboard_section and keep the existing two kinds",
  );
  // The additive rule: no column, no index, no data change.
  assert.equal(/DROP\s+TABLE/i.test(sql), false);
  assert.equal(/DELETE\s+FROM/i.test(sql), false, "049 must not delete rows");
  assert.equal(/TRUNCATE/i.test(sql), false);
  assert.equal(/ALTER\s+TABLE[^;]*ADD\s+COLUMN/i.test(sql), false, "049 adds no column");
});

test("the down script restores the original CHECK and only deletes the cache row", () => {
  const file = path.join(DB, "migration_049_product_intel_snapshot_kind_down.sql");
  assert.equal(fs.existsSync(file), true, "the down script must exist for the owner");
  const sql = fs.readFileSync(file, "utf-8");
  assert.match(sql, /CHECK\s*\(\s*kind\s+IN\s*\(\s*'overview'\s*,\s*'brand_presence'\s*\)\s*\)/);
  // Narrowing the CHECK requires removing the now-invalid row first. That is a
  // row deletion, so the script must say so and stay inside a transaction.
  assert.match(sql, /DELETE\s+FROM\s+public\.product_intel_snapshots/i);
  assert.match(sql, /WHERE\s+kind\s*=\s*'dashboard_section'/i);
  assert.match(sql, /BEGIN;/);
  assert.match(sql, /COMMIT;/);
});

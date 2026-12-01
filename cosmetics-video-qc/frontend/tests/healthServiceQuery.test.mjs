import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * CHECKPOINT 16 — the sidebar health poll must not select a column that does not exist.
 *
 * THE BUG THIS PREVENTS
 *   loadHealth() in healthService.js selected
 *     id, status, created_at, started_at
 *   from competitor_check_runs. That table has `started_at` and NO `created_at`
 *   (backend/db/supabase_schema.sql, "CREATE TABLE competitor_check_runs"). PostgREST
 *   answered 42703 "column competitor_check_runs.created_at does not exist", which is
 *   an HTTP 400 — once every poll of /api/health/detail, i.e. about every 4 seconds.
 *   The error also set `checksResult.error`, so `buildQueue` was skipped entirely and
 *   the sidebar lost its queued/running summary.
 *
 * WHY A STATIC TEST
 *   Unit tests mock the Supabase client, so a wrong column name is invisible to them:
 *   the mock returns whatever it is asked for. Only the real database rejects it. This
 *   reads the source, which is the cheapest place to catch the same mistake again.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVICE = path.resolve(HERE, "..", "src", "lib", "healthService.js");
const SCHEMA = path.resolve(HERE, "..", "..", "backend", "db", "supabase_schema.sql");
// Product Intel's queue table is created by migration 033, not by the main schema.
const PI_MIGRATION = path.resolve(
  HERE, "..", "..", "backend", "db", "migration_033_product_intel_scans.sql",
);

/** The `.select("...")` that immediately follows `.from("<table>")` for one table. */
function selectFor(source, table) {
  const pattern = new RegExp(
    `\\.from\\("${table}"\\)\\s*\\.select\\(\\s*["'\`]([^"'\`]+)["'\`]`,
    "g",
  );
  return [...source.matchAll(pattern)].map((match) => match[1]);
}

/** The columns a `CREATE TABLE <name>` declares, in order, as the schema file writes it. */
function columnsOf(table, file = SCHEMA) {
  const sql = fs.readFileSync(file, "utf-8");
  const pattern = new RegExp(`CREATE TABLE IF NOT EXISTS (?:public\\.)?${table} \\(`);
  const match = sql.match(pattern);
  assert.notEqual(match, null, `${table} must be declared in ${path.basename(file)}`);
  const start = match.index;
  // Read to the matching closing paren of this statement.
  let depth = 0;
  let index = sql.indexOf("(", start);
  const open = index;
  for (; index < sql.length; index += 1) {
    if (sql[index] === "(") depth += 1;
    else if (sql[index] === ")") {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  const body = sql.slice(open + 1, index);
  const columns = new Set();
  for (const line of body.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("--")) continue;
    const columnMatch = trimmed.match(/^([a-z_][a-z0-9_]*)\s+[A-Z]/i);
    // Skip table-level clauses such as PRIMARY KEY (...).
    if (columnMatch && !/^(primary|foreign|unique|check|constraint)$/i.test(columnMatch[1])) {
      columns.add(columnMatch[1]);
    }
  }
  // Columns added by later migrations in the same file.
  const alters = sql.matchAll(
    new RegExp(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ([a-z_][a-z0-9_]*)`, "gi"),
  );
  for (const alter of alters) columns.add(alter[1]);
  return columns;
}

test("healthService never selects created_at from competitor_check_runs", () => {
  const source = fs.readFileSync(SERVICE, "utf-8");
  const selects = selectFor(source, "competitor_check_runs");
  assert.ok(selects.length > 0, "the check-run poll must still exist");
  for (const select of selects) {
    const columns = select.split(",").map((part) => part.trim());
    assert.equal(
      columns.includes("created_at"),
      false,
      `healthService selects created_at from competitor_check_runs, which has no such ` +
        `column; the poll 400s and the queue summary is lost. Select: "${select}"`,
    );
  }
});

test("every column healthService selects from competitor_check_runs exists", () => {
  const declared = columnsOf("competitor_check_runs");
  const source = fs.readFileSync(SERVICE, "utf-8");
  for (const select of selectFor(source, "competitor_check_runs")) {
    for (const column of select.split(",").map((part) => part.trim()).filter(Boolean)) {
      assert.ok(
        declared.has(column),
        `competitor_check_runs has no column "${column}" (declared: ${[...declared].join(", ")})`,
      );
    }
  }
});

test("the columns the OTHER polled tables are asked for all exist", () => {
  // analysis_jobs.created_at DOES exist; this pins that so the competitor fix is not
  // "fixed" again by removing a column that is genuinely there.
  const source = fs.readFileSync(SERVICE, "utf-8");
  for (const table of ["analysis_jobs", "scraper_runs"]) {
    const declared = columnsOf(table);
    for (const select of selectFor(source, table)) {
      for (const column of select.split(",").map((part) => part.trim()).filter(Boolean)) {
        assert.ok(declared.has(column), `${table} has no column "${column}"`);
      }
    }
  }
  assert.ok(columnsOf("analysis_jobs").has("created_at"), "analysis_jobs HAS created_at");
  assert.equal(
    columnsOf("competitor_check_runs").has("created_at"),
    false,
    "competitor_check_runs must still NOT have created_at",
  );
});

test("buildQueue still reads a check's started_at when created_at is absent", () => {
  // The column was removed, not the behaviour: a queued check must still contribute to
  // oldestQueuedAt through its started_at.
  const source = fs.readFileSync(SERVICE, "utf-8");
  assert.match(
    source,
    /queuedChecks\.map\(\(row\) => Date\.parse\(row\.created_at \|\| row\.started_at\)\)/,
    "buildQueue must fall back to started_at for checks",
  );
});

// -------------------------------------------------------------- CHECKPOINT 17 ---

test("the product_intel_scan_jobs poll selects only columns the table has", () => {
  const declared = columnsOf("product_intel_scan_jobs", PI_MIGRATION);
  assert.ok(declared.has("created_at"));
  assert.ok(declared.has("started_at"));
  const source = fs.readFileSync(SERVICE, "utf-8");
  const selects = selectFor(source, "product_intel_scan_jobs");
  assert.ok(selects.length > 0, "the Product Intel queue must be polled");
  for (const select of selects) {
    for (const column of select.split(",").map((part) => part.trim()).filter(Boolean)) {
      assert.ok(
        declared.has(column),
        `product_intel_scan_jobs has no column "${column}" (declared: ${[...declared].join(", ")})`,
      );
    }
  }
});

test("the health queue counts product_intel rows in both totals", () => {
  const source = fs.readFileSync(SERVICE, "utf-8");
  assert.match(source, /productIntelQueued/);
  assert.match(source, /productIntelRunning/);
  assert.match(source, /queuedJobs\.length \+ queuedRuns\.length \+ queuedChecks\.length/);
  assert.match(
    source,
    /buildQueue\(jobs, runs, checks, productIntelJobs\)/,
    "loadHealth must pass the Product Intel rows into buildQueue",
  );
});

test("a Trends scan row counts for the sidebar badge", () => {
  // STEP 4: a trends_scan job is a scraper_runs row like any scrape. The poll
  // must not filter by run_type, or the badge would say Standby while the worker
  // is scanning TikTok.
  const source = fs.readFileSync(SERVICE, "utf-8");
  const start = source.indexOf('.from("scraper_runs")');
  const end = source.indexOf('.from("competitor_check_runs")');
  assert.ok(start !== -1 && end > start, "the scraper_runs poll must still exist");
  const block = source.slice(start, end);
  assert.equal(block.includes("run_type"), false, "no run_type filter on scraper_runs");
  assert.match(block, /\.in\("status", \["queued", "running"\]\)/);
});

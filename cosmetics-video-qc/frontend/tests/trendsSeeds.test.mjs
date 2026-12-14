/**
 * Settings -> Trends sources: the seed rules, the route contract, and the ONE
 * approved deletion.
 *
 * The owner approved deleting a single `trend_seeds` row per request. These tests pin
 * exactly that scope: one row, by id, authenticated, and nothing else in the database
 * or in storage. `trend_items.found_by` is a plain TEXT[] with no foreign key (the
 * migration declares no REFERENCES at all), so the reels and the runs keep their terms.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);

const {
  SEED_KINDS,
  SEED_TERM_MAX,
  displaySeedTerm,
  normalizeSeedTerm,
  validateSeed,
} = await import("../src/lib/trends/seeds.js");
const { seedCounts } = await import("../src/lib/trends/items.js");

test("normalizeSeedTerm lowercases, trims and drops a leading hash", () => {
  assert.equal(normalizeSeedTerm("  Makeup   Counter Skit "), "makeup counter skit");
  assert.equal(normalizeSeedTerm("#funnyretail"), "funnyretail");
  assert.equal(normalizeSeedTerm("##MEME cut"), "meme cut");
  assert.equal(normalizeSeedTerm(""), "");
  assert.equal(normalizeSeedTerm(null), "");
  assert.equal(normalizeSeedTerm(undefined), "");
});

test("displaySeedTerm puts the # back for a hashtag and only for a hashtag", () => {
  assert.equal(displaySeedTerm("funnyretail", "hashtag"), "#funnyretail");
  assert.equal(displaySeedTerm("funnyretail", "search"), "funnyretail");
});

test("the accepted kinds cover TikTok, YouTube, Instagram and Facebook", () => {
  assert.deepEqual([...SEED_KINDS], [
    "search",
    "hashtag",
    "youtube_search",
    "youtube_chart",
    "instagram_search",
    "facebook_search",
  ]);
});

test("validateSeed explains itself instead of throwing", () => {
  assert.deepEqual(validateSeed({ term: "  Beauty  Skit ", kind: "search" }), {
    ok: true,
    term: "beauty skit",
  });
  assert.equal(validateSeed({ term: "   " }).ok, false);
  assert.equal(validateSeed({ term: "x" }).ok, true);
  const long = validateSeed({ term: "x".repeat(SEED_TERM_MAX + 1) });
  assert.equal(long.ok, false);
  assert.match(long.error, /characters/);
  assert.equal(validateSeed({ term: "ok", kind: "reel" }).ok, false);
});

test("seedCounts buckets by normalised term and counts hidden and shortlisted", () => {
  const counts = seedCounts([
    { status: "new", found_by: ["Makeup Counter Skit"] },
    { status: "hidden", found_by: ["makeup counter skit"] },
    { status: "shortlisted", found_by: ["makeup counter skit", "funnyretail"] },
    { status: "new", found_by: [] },
    { status: "new", found_by: null },
  ]);
  assert.deepEqual(counts["makeup counter skit"], { found: 3, hidden: 1, shortlisted: 1 });
  assert.deepEqual(counts.funnyretail, { found: 1, hidden: 0, shortlisted: 1 });
});

/** A recording fake of the supabase chain the seeds helpers use. */
function fakeSupabase(rows = []) {
  const writes = [];
  const table = {
    _rows: [...rows],
    select() { return table; },
    order() { return Promise.resolve({ data: [...table._rows], error: null }); },
    eq(column, value) {
      table._matched = table._rows.filter((row) => row[column] === value);
      return table;
    },
    insert(payload) {
      writes.push({ op: "insert", payload });
      const row = { id: table._rows.length + 1, ...payload };
      table._rows.push(row);
      return { select: () => Promise.resolve({ data: [row], error: null }) };
    },
    update(payload) {
      writes.push({ op: "update", payload });
      return {
        eq(column, value) {
          const row = table._rows.find((entry) => entry[column] === value);
          if (row) Object.assign(row, payload);
          return {
            select: () => Promise.resolve({ data: row ? [row] : [], error: null }),
          };
        },
      };
    },
  };
  return { writes, table: () => table, from: () => table };
}

test("createSeed writes a normalised row and never a delete", async () => {
  const { createSeed } = await import("../src/lib/trends/items.js");
  const supabase = fakeSupabase([]);
  const row = await createSeed(supabase, { term: "new term", kind: "search", isActive: true });
  assert.equal(row.term, "new term");
  assert.equal(row.kind, "search");
  assert.equal(row.is_active, true);
  assert.equal(supabase.writes.length, 1);
  assert.equal(supabase.writes[0].op, "insert");
});

test("setSeedActive updates the flag and touches no other field", async () => {
  const { setSeedActive } = await import("../src/lib/trends/items.js");
  const supabase = fakeSupabase([{ id: 7, term: "keep me", kind: "search", is_active: true }]);
  const row = await setSeedActive(supabase, 7, false);
  assert.equal(row.is_active, false);
  assert.equal(row.term, "keep me");
  const { op, payload } = supabase.writes[0];
  assert.equal(op, "update");
  assert.equal(payload.is_active, false);
  assert.deepEqual(Object.keys(payload).sort(), ["is_active", "updated_at"]);
});

test("the seeds route exposes GET, POST, PATCH and DELETE with the approved boundaries", async () => {
  const fs = await import("node:fs");
  const source = fs.readFileSync(
    new URL("../src/app/api/trends/seeds/route.js", import.meta.url),
    "utf8",
  );
  for (const handler of [
    "export async function GET",
    "export async function POST",
    "export async function PATCH",
    "export async function DELETE",
  ]) {
    assert.ok(source.includes(handler), handler);
  }

  // DELETE requires a signed-in user before it touches anything.
  const deleteBlock = source.slice(source.indexOf("export async function DELETE"));
  assert.match(deleteBlock, /await getCurrentUser\(\)/);
  assert.match(deleteBlock, /status: 401/);
  // ...and an id in the body.
  assert.match(deleteBlock, /Number\(body\.seedId\)/);
  assert.match(deleteBlock, /Number\.isInteger\(seedId\)/);
  assert.match(deleteBlock, /status: 400/);
  // An unknown id is a 404, never a silent success.
  assert.match(deleteBlock, /status: 404/);

  // Only the helper is called; the route names no table of its own.
  assert.match(deleteBlock, /deleteSeed\(supabase, seedId\)/);
  assert.equal(/trend_items|trend_runs|deleteTrendsVideoObject|\.delete\(\)/.test(deleteBlock), false,
    "DELETE must not touch items, runs or storage");

  // The whole route file names only trend_seeds (via the helpers) — never items.
  assert.equal(/from\(["']trend_items["']\)/.test(source), false);
  // A source is still switch-off-able, and the term is still normalised.
  assert.match(source, /setSeedActive/);
  assert.match(source, /normalizeSeedTerm/);
});

test("deleteSeed deletes one row by id and nothing else", async () => {
  const { deleteSeed, SEEDS_TABLE } = await import("../src/lib/trends/items.js");
  assert.equal(SEEDS_TABLE, "trend_seeds");

  const deleted = [];
  const supabase = {
    from(table) {
      assert.equal(table, "trend_seeds", "only the seeds table may be named");
      return {
        delete() {
          deleted.push({ op: "delete", table });
          return {
            eq(column, value) {
              assert.equal(column, "id");
              return {
                select: () => Promise.resolve({
                  data: value === 7 ? [{ id: 7, term: "x", kind: "search", is_active: true }] : [],
                  error: null,
                }),
              };
            },
          };
        },
      };
    },
  };

  const row = await deleteSeed(supabase, 7);
  assert.equal(row.id, 7);
  assert.equal(deleted.length, 1);
  assert.equal(deleted[0].op, "delete");

  // An unknown id returns null so the route can answer 404.
  assert.equal(await deleteSeed(supabase, 999), null);
  // A bad id never reaches the database at all.
  assert.equal(await deleteSeed(supabase, 0), null);
  assert.equal(await deleteSeed(supabase, -1), null);
  assert.equal(await deleteSeed(supabase, "abc"), null);
  assert.equal(await deleteSeed(supabase, null), null);
});

test("deleting a seed leaves no foreign key to cascade into items or runs", async () => {
  const fs = await import("node:fs");
  const migration = fs.readFileSync(
    new URL("../../backend/db/migration_050_trends.sql", import.meta.url),
    "utf8",
  );
  // The claim in the route and the report: there is no FK from trend_items to
  // trend_seeds, so removing a source cannot remove or alter a reel.
  assert.equal(/REFERENCES/i.test(migration), false, "migration 050 declares no REFERENCES");
  assert.equal(/FOREIGN\s+KEY/i.test(migration), false, "migration 050 declares no FOREIGN KEY");
  // found_by is a plain text list of terms.
  assert.match(migration, /found_by\s+TEXT\[\]/);
});

test("the Settings card sends DELETE with the seed id and nothing else", async () => {
  const fs = await import("node:fs");
  const source = fs.readFileSync(
    new URL("../src/app/settings/TrendsSourcesCard.jsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /method:\s*"DELETE"/);
  assert.match(source, /JSON\.stringify\(\{\s*seedId/);
  // Deleting is a separate action from the pause toggle.
  assert.match(source, /data-testid="trends-seed-delete"/);
  assert.match(source, /data-testid="trends-seed-toggle"/);
  // The confirm dialog carries the approved wording and the found count.
  assert.match(source, /Delete this source\?/);
  assert.match(source, /will no longer be searched/);
  assert.match(source, /already found stay in Trends/);
  assert.match(source, /Delete source/);
  // No raw id is ever rendered.
  assert.equal(/>\s*\{seed\.id\}\s*</.test(source), false);
  assert.match(source, /key=\{seed\.id\}/);
});

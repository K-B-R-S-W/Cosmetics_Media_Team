/**
 * Settings -> Trends sources: the seed rules and the route contract.
 *
 * A seed row is never deleted (items reference its term), so "off" is the only
 * removal, and the term is normalised on the way in so the unique (term, kind)
 * index stays a plain btree.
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

test("only search and hashtag are accepted kinds", () => {
  assert.deepEqual([...SEED_KINDS], ["search", "hashtag"]);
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

test("the seeds route exposes GET, POST and PATCH and never a DELETE", async () => {
  const fs = await import("node:fs");
  const source = fs.readFileSync(
    new URL("../src/app/api/trends/seeds/route.js", import.meta.url),
    "utf8",
  );
  for (const handler of ["export async function GET", "export async function POST", "export async function PATCH"]) {
    assert.ok(source.includes(handler), handler);
  }
  assert.equal(/export async function DELETE/.test(source), false);
  // The deactivate path is the only "removal" the API offers.
  assert.match(source, /setSeedActive/);
  // No raw id is ever rendered by the card, so a body must not echo one as a label.
  assert.match(source, /normalizeSeedTerm/);
});

test("the Settings card never renders a raw seed id and never calls DELETE", async () => {
  const fs = await import("node:fs");
  const source = fs.readFileSync(
    new URL("../src/app/settings/TrendsSourcesCard.jsx", import.meta.url),
    "utf8",
  );
  assert.equal(/"DELETE"/.test(source), false);
  // The id is used only as a React key and as a request field.
  assert.match(source, /key=\{seed\.id\}/);
  assert.equal(/>\s*\{seed\.id\}\s*</.test(source), false);
  assert.match(source, /data-testid="trends-seed-toggle"/);
});

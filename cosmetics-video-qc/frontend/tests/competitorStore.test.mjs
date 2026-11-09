import test from "node:test";
import assert from "node:assert/strict";

import {
  buildCompetitorRecords,
  createHttpCompetitorStore,
  createSupabaseCompetitorStore,
  firstInvalidCompetitorLink,
  importCompetitors,
  MAX_SEARCH_KEYWORDS,
  mergeImportedCompetitors,
  normalizeFacebookUrl,
  normalizeInstagramUrl,
  normalizeSearchKeywords,
  normalizeTikTokUrl,
  parseCompetitorImport,
  reconcileCompetitors,
  savedCompetitorsMessage,
  searchKeywordsText,
  validateProfileLink,
} from "../src/lib/competitorStore.js";

/** A Supabase double that records every call; `.delete()` is tracked separately. */
function fakeSupabase({ error = null } = {}) {
  const calls = [];

  return {
    calls,
    from(table) {
      const record = { table };
      calls.push(record);
      return {
        upsert(rows, options) {
          record.op = "upsert";
          record.rows = rows;
          record.options = options;
          return Promise.resolve({ error });
        },
        update(values) {
          record.op = "update";
          record.values = values;
          return {
            eq(column, value) {
              record.eq = [column, value];
              return Promise.resolve({ error });
            },
          };
        },
        delete() {
          record.op = "delete";
          return {
            eq(column, value) {
              record.eq = [column, value];
              return Promise.resolve({ error });
            },
          };
        },
      };
    },
  };
}

function fakeHttpStore({ saved = 0, rows = [], failWith = null } = {}) {
  const calls = [];
  return {
    calls,
    async list() {
      calls.push({ op: "list" });
      if (failWith) throw new Error(failWith);
      return rows;
    },
    async save(competitors) {
      calls.push({ op: "save", competitors });
      if (failWith) throw new Error(failWith);
      return { success: true, saved };
    },
    async remove(id) {
      calls.push({ op: "remove", id });
      return { success: true, deleted: 1, id };
    },
  };
}
// TESTS-BELOW

test("handle normalisation keeps the existing rules", () => {
  assert.equal(normalizeInstagramUrl("@spacelyon"), "https://www.instagram.com/spacelyon");
  assert.equal(normalizeInstagramUrl("https://instagram.com/spacelyon/"), "https://www.instagram.com/spacelyon");
  assert.equal(normalizeTikTokUrl("tiktok.com/@spacelyon"), "https://www.tiktok.com/@spacelyon");
  assert.equal(normalizeFacebookUrl("facebook.com/spacelyon"), "https://facebook.com/spacelyon");
  assert.equal(normalizeFacebookUrl(""), "");
});

test("P5.2: search keywords are normalised, deduplicated and capped", () => {
  assert.deepEqual(normalizeSearchKeywords("Janet skincare, glow booster"), [
    "Janet skincare",
    "glow booster",
  ]);
  // Duplicates after lowercasing/removing punctuation, and anything under 4 characters.
  assert.deepEqual(normalizeSearchKeywords(["Janet", " JANET ", "janet.skincare", "lk"]), [
    "Janet",
    "janet.skincare",
  ]);
  assert.deepEqual(normalizeSearchKeywords(""), []);
  assert.deepEqual(normalizeSearchKeywords(null), []);
  assert.deepEqual(normalizeSearchKeywords([1, 2, 3, 4]), []);
  assert.equal(
    normalizeSearchKeywords("dddd, eeeee, ffffff, ggggggg, hhhhhhhh, iiiiiiiii, jjjjjjjjjj").length,
    MAX_SEARCH_KEYWORDS,
  );
  assert.equal(searchKeywordsText(["Janet", "glow booster"]), "Janet, glow booster");
});

test("P5.2: buildCompetitorRecords always sends search_keywords (NOT NULL column)", () => {
  const built = buildCompetitorRecords([
    { name: "Janet", tiktok_handle: "https://www.tiktok.com/@janetsrilanka", search_keywords: "glow booster" },
    { name: "Blushme", instagram_handle: "https://www.instagram.com/blushme.lk" },
  ]);
  const janet = built.records.find((record) => record.name === "Janet");
  const blushme = built.records.find((record) => record.name === "Blushme");
  assert.deepEqual(janet.search_keywords, ["glow booster"]);
  assert.deepEqual(blushme.search_keywords, []);
});

test("P5.2: an imported keyword list is normalised like a typed one", () => {
  const parsed = parseCompetitorImport(
    JSON.stringify([{ name: "Janet", tiktok_handle: "@janetsrilanka", search_keywords: "Janet, glow booster" }]),
  );
  assert.deepEqual(parsed[0].search_keywords, ["Janet", "glow booster"]);
});

test("buildCompetitorRecords maps a row to one record per platform", () => {
  const built = buildCompetitorRecords([
    { name: "Spa Ceylon", instagram_handle: "@spacelyon", tiktok_handle: "spacelyon", facebook_url: "facebook.com/spacelyon", active: 1 },
    { name: "  ", instagram_handle: "ignored" },
  ]);

  assert.equal(built.saved, 1);
  assert.deepEqual(
    built.records.map((record) => record.platform),
    ["instagram", "tiktok", "facebook"],
  );
  assert.deepEqual(built.activeIg, ["https://www.instagram.com/spacelyon"]);
  assert.deepEqual(built.activeFb, ["https://facebook.com/spacelyon"]);
  // P4.1 STEP 2: the saved link is stored on the row, the handle is derived from it.
  assert.equal(built.records[0].profile_url, "https://www.instagram.com/spacelyon");
  assert.equal(built.records[0].handle, built.records[0].profile_url);
});

test("P6: a YouTube link or @handle becomes one additive platform row", () => {
  const built = buildCompetitorRecords([
    { name: "Spa Ceylon", youtube_url: "@spacelyon", active: 1 },
    { name: "Janet", youtube_url: "https://www.youtube.com/@janetsrilanka", active: 1 },
  ]);
  assert.deepEqual(
    built.records.map((record) => record.platform),
    ["youtube", "youtube"],
  );
  assert.equal(built.records[0].profile_url, "https://www.youtube.com/@spacelyon");
  assert.equal(built.records[1].profile_url, "https://www.youtube.com/@janetsrilanka");

  assert.deepEqual(validateProfileLink("youtube", "@spacelyon"), {
    ok: true,
    url: "https://www.youtube.com/@spacelyon",
    handle: "https://www.youtube.com/@spacelyon",
    error: null,
  });
  assert.equal(validateProfileLink("youtube", "https://youtu.be/abc").ok, true);
  assert.equal(validateProfileLink("youtube", "https://www.instagram.com/spacelyon").ok, false);
});

test("P6: a YouTube link in the Instagram field is rejected", () => {
  const invalid = firstInvalidCompetitorLink([
    { name: "Spa Ceylon", instagram_handle: "https://www.youtube.com/@spacelyon" },
  ]);
  assert.equal(invalid.platform, "instagram");
  assert.equal(invalid.field, "instagram_handle");
});

test("a link is validated by pattern and platform", () => {
  assert.deepEqual(validateProfileLink("instagram", "https://www.instagram.com/spacelyon/"), {
    ok: true,
    url: "https://www.instagram.com/spacelyon",
    handle: "spacelyon",
    error: null,
  });
  assert.equal(validateProfileLink("tiktok", "tiktok.com/@spacelyon").url, "https://www.tiktok.com/@spacelyon");
  assert.equal(validateProfileLink("facebook", "facebook.com/spacelyon").url, "https://facebook.com/spacelyon");
  // an empty field is allowed (it clears the link)
  assert.deepEqual(validateProfileLink("instagram", "  "), { ok: true, url: "", handle: "", error: null });
});

test("a TikTok link in the Instagram field is rejected", () => {
  const result = validateProfileLink("instagram", "https://www.tiktok.com/@spacelyon");
  assert.equal(result.ok, false);
  assert.match(result.error, /TikTok link/);
  const invalid = firstInvalidCompetitorLink([
    { name: "Spa Ceylon", instagram_handle: "https://www.tiktok.com/@spacelyon" },
  ]);
  assert.equal(invalid.platform, "instagram");
  assert.equal(invalid.field, "instagram_handle");
});

test("the store refuses a wrong-platform link before writing anything", async () => {
  const supabase = fakeSupabase();
  const store = createSupabaseCompetitorStore(supabase);
  await assert.rejects(
    () => store.save([{ name: "Spa Ceylon", instagram_handle: "https://www.tiktok.com/@spacelyon" }]),
    /TikTok link/,
  );
  assert.equal(supabase.calls.length, 0);
});

test("the route's upsert never deletes a competitor row", async () => {
  const supabase = fakeSupabase();
  const store = createSupabaseCompetitorStore(supabase);

  await store.save([
    { name: "Spa Ceylon", instagram_handle: "spacelyon", active: 1 },
    { name: "Beauty Harbour", tiktok_handle: "beautyharbour.lk", active: 0 },
  ]);

  assert.equal(supabase.calls.filter((call) => call.op === "delete").length, 0);
  const competitorCalls = supabase.calls.filter((call) => call.table === "competitors" && call.op === "upsert");
  assert.equal(competitorCalls.length, 1);
  // A row that is missing from the payload is simply not mentioned.
  assert.equal(competitorCalls[0].rows.length, 2);
  assert.equal(competitorCalls[0].options.onConflict, "platform,handle");
});

test("DELETE removes exactly one row by id", async () => {
  const supabase = fakeSupabase();
  const store = createSupabaseCompetitorStore(supabase);

  const result = await store.remove("row-1");

  const deleteCalls = supabase.calls.filter((call) => call.op === "delete");
  assert.equal(deleteCalls.length, 1);
  assert.equal(deleteCalls[0].table, "competitors");
  assert.deepEqual(deleteCalls[0].eq, ["id", "row-1"]);
  assert.deepEqual(result, { deleted: 1, id: "row-1" });
});

test("a delete failure is reported, not swallowed", async () => {
  const supabase = fakeSupabase({ error: { message: "row not found" } });
  const store = createSupabaseCompetitorStore(supabase);

  await assert.rejects(() => store.remove("row-1"), /Failed to delete competitor: row not found/);
});

test("the import flow saves immediately and then re-reads the table", async () => {
  const serverRows = [
    { id: "db-1", name: "Spa Ceylon", instagram_handle: "https://www.instagram.com/spacelyon", tiktok_handle: "", facebook_url: "", active: 1 },
    { id: "db-2", name: "Beauty Harbour", instagram_handle: "https://www.instagram.com/beautyharbour.lk", tiktok_handle: "", facebook_url: "", active: 1 },
  ];
  const store = fakeHttpStore({ saved: 2, rows: serverRows });
  const text = JSON.stringify([
    { name: "Spa Ceylon", instagram_handle: "@spacelyon" },
    { name: "Beauty Harbour", instagram_handle: "@beautyharbour.lk" },
  ]);

  const result = await importCompetitors(store, [], text);

  assert.deepEqual(store.calls.map((call) => call.op), ["save", "list"]);
  assert.equal(store.calls[0].competitors.length, 2);
  assert.equal(result.saved, 2);
  assert.equal(result.message, "Saved 2 competitors");
  assert.deepEqual(result.competitors.map((row) => row.id), ["db-1", "db-2"]);
});

test("the import flow surfaces the exact server error", async () => {
  const store = fakeHttpStore({ failWith: "duplicate key value violates unique constraint" });

  await assert.rejects(
    () => importCompetitors(store, [], JSON.stringify([{ name: "X", instagram_handle: "x" }])),
    /duplicate key value violates unique constraint/,
  );
  assert.deepEqual(store.calls.map((call) => call.op), ["save"]);
});

test("the import parser rejects anything that is not a usable array", () => {
  assert.throws(() => parseCompetitorImport("{not json"), /Expected a JSON array/);
  assert.throws(() => parseCompetitorImport(JSON.stringify({ name: "x" })), /Expected a JSON array/);
  assert.throws(() => parseCompetitorImport("[]"), /No valid competitor entries found/);
  assert.deepEqual(parseCompetitorImport(JSON.stringify([{ name: "x" }])), [{ name: "x" }]);
});

test("mergeImportedCompetitors matches brands case-insensitively and keeps ids", () => {
  const merged = mergeImportedCompetitors(
    [{ id: "db-1", name: "spa ceylon", instagram_handle: "old" }],
    [{ name: "Spa Ceylon", instagram_handle: "new" }],
  );

  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, "db-1");
  assert.equal(merged[0].instagram_handle, "new");
});

test("reconcileCompetitors keeps unsaved drafts and merges in-flight rows in place", () => {
  const local = [
    { id: "db-1", name: "Spa Ceylon", instagram_handle: "typed but not saved yet" },
    { id: "draft-1", name: "", instagram_handle: "" },
  ];

  const reconciled = reconcileCompetitors([{ id: "db-1", name: "Spa Ceylon" }], local, new Set(["db-1"]));

  // P5 STEP 1: the in-flight row wins in place, so the same id is never rendered twice.
  assert.deepEqual(reconciled.map((row) => row.id), ["db-1", "draft-1"]);
  assert.equal(reconciled[0].instagram_handle, "typed but not saved yet");
});

test("savedCompetitorsMessage pluralises like the UI notice", () => {
  assert.equal(savedCompetitorsMessage(1), "Saved 1 competitor");
  assert.equal(savedCompetitorsMessage(3), "Saved 3 competitors");
  assert.equal(savedCompetitorsMessage(0), "Saved 0 competitors");
});

test("the HTTP store reads, posts and deletes through the API routes", async () => {
  const requests = [];
  const fetcher = async (url, options = {}) => {
    requests.push({ url, options });
    if (options.method === "DELETE") {
      return { ok: true, json: async () => ({ success: true, deleted: 1 }) };
    }
    if (options.method === "POST") {
      return { ok: true, json: async () => ({ success: true, saved: 1 }) };
    }
    return { ok: true, json: async () => [{ id: "db-1", name: "Spa Ceylon" }] };
  };

  const store = createHttpCompetitorStore(fetcher);
  assert.deepEqual(await store.list(), [{ id: "db-1", name: "Spa Ceylon" }]);
  await store.save([{ name: "Spa Ceylon", instagram_handle: "spacelyon" }]);
  await store.remove("db-1");

  assert.equal(requests[0].url, "/api/settings/competitors");
  assert.equal(requests[1].options.method, "POST");
  assert.equal(requests[2].url, "/api/settings/competitors/db-1");
  assert.equal(requests[2].options.method, "DELETE");
});


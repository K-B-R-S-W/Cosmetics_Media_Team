import test from "node:test";
import assert from "node:assert/strict";

import { decideSuggestion, enqueueSearch, readSearch } from "../src/lib/productIntel/search.js";

const PRODUCT = "11111111-1111-4111-8111-111111111111";
const SUGGESTION = "33333333-3333-4333-8333-333333333333";
const NOW = Date.parse("2026-12-11T06:00:00Z");
const wake = async () => ({ enabled: true, started: true });

/** The few query shapes search.js uses, over plain arrays. */
function fakeSupabase(tables) {
  return {
    tables,
    from(name) {
      const rows = (tables[name] ||= []);
      const filters = [];
      let patch = null;
      const query = {
        select: () => query,
        order: () => query,
        limit: () => query,
        eq: (column, value) => (filters.push((row) => row[column] === value), query),
        in: (column, values) => (filters.push((row) => values.includes(row[column])), query),
        update: (value) => ((patch = value), query),
        insert: async (row) => {
          const active = (other) => ["queued", "running"].includes(other.status);
          if (name === "product_intel_searches" && rows.some(active)) return { error: { code: "23505" } };
          rows.push({ ...row });
          return { error: null };
        },
        then: (resolve, reject) => {
          const found = rows.filter((row) => filters.every((keep) => keep(row)));
          if (patch) found.forEach((row) => Object.assign(row, patch));
          return Promise.resolve({ data: found, error: null }).then(resolve, reject);
        },
      };
      return query;
    },
  };
}

function tables(extra = {}) {
  return {
    product_intel_own_products: [{ id: PRODUCT, title: "Serum" }],
    product_intel_data_epoch: [{ id: 1, epoch: 4 }],
    product_intel_suggestions: [
      {
        id: SUGGESTION,
        own_product_id: PRODUCT,
        own_variant_id: "v1",
        store_id: "s1",
        status: "suggested",
        score: 0.9,
        flags: [],
        offer: { store_id: "s1", external_product_id: "9", variant_key: "", title: "Serum 30ml" },
        pair: { evidence: {}, evidence_hash: "h", confidence: "name_medium", reason: "medium_name" },
      },
    ],
    ...extra,
  };
}

const decide = (supabase, decision) =>
  decideSuggestion({ supabase, userId: "person", suggestionId: SUGGESTION, decision });

test("a double click returns the one active search", async () => {
  const supabase = fakeSupabase(tables());
  const first = await enqueueSearch({ supabase, productId: PRODUCT, wake, now: NOW });
  const second = await enqueueSearch({ supabase, productId: PRODUCT, wake, now: NOW });
  assert.deepEqual([first.created, second.created], [true, false]);
  assert.equal(second.search.id, first.search.id);
  assert.equal(supabase.tables.product_intel_searches.length, 1);
});

test("an unknown product is refused, not queued", async () => {
  const supabase = fakeSupabase(tables());
  for (const productId of ["nonsense", "22222222-2222-4222-8222-222222222222"]) {
    await assert.rejects(enqueueSearch({ supabase, productId, wake }), /Product not found/);
  }
  assert.equal((supabase.tables.product_intel_searches || []).length, 0);
});

test("reading a search never returns the stored evidence", async () => {
  const supabase = fakeSupabase(tables());
  const { search } = await enqueueSearch({ supabase, productId: PRODUCT, wake, now: NOW });
  const result = await readSearch({ supabase, searchId: search.id, now: NOW });
  assert.equal(result.suggestions.length, 1);
  assert.equal(result.suggestions[0].title, "Serum 30ml");
  assert.equal("pair" in result.suggestions[0], false);
});

test("accepting writes one offer, a confirmed match and the audit row", async () => {
  const supabase = fakeSupabase(tables());
  const answer = await decide(supabase, "confirm");
  const { product_intel_offers: offers, product_intel_matches: matches } = supabase.tables;
  assert.equal(answer.status, "accepted");
  assert.equal(offers.length, 1);
  assert.deepEqual(
    [matches[0].state, matches[0].confidence, matches[0].reviewed_by, matches[0].offer_id],
    ["accepted", "confirmed", "person", offers[0].id],
  );
  assert.equal(supabase.tables.product_intel_review_decisions.length, 1);
  assert.equal(supabase.tables.product_intel_data_epoch[0].epoch, 5);
  assert.equal((await decide(supabase, "confirm")).already, true);
  assert.equal(matches.length, 1);
  await assert.rejects(decide(supabase, "reject"), /already decided/);
});

test("rejecting is saved as a reviewed, rejected match", async () => {
  const supabase = fakeSupabase(tables());
  await decide(supabase, "reject");
  const [match] = supabase.tables.product_intel_matches;
  assert.deepEqual([match.state, match.reviewed_by], ["rejected", "person"]);
});

test("a listing a scan already saved is not rewritten", async () => {
  const saved = { id: "o1", store_id: "s1", external_product_id: "9", variant_key: "", title: "From the scan" };
  const supabase = fakeSupabase(tables({ product_intel_offers: [saved] }));
  await decide(supabase, "confirm");
  assert.deepEqual(supabase.tables.product_intel_offers, [saved]);
  assert.equal(supabase.tables.product_intel_matches[0].offer_id, "o1");
});

test("an earlier person's decision on the same pair stands", async () => {
  const supabase = fakeSupabase(
    tables({
      product_intel_offers: [{ id: "o1", store_id: "s1", external_product_id: "9", variant_key: "" }],
      product_intel_matches: [
        { id: "m1", own_variant_id: "v1", store_id: "s1", offer_id: "o1", state: "rejected", reviewed_by: "other" },
      ],
    }),
  );
  const answer = await decide(supabase, "confirm");
  assert.deepEqual([answer.status, answer.kept_earlier], ["rejected", true]);
  assert.equal(supabase.tables.product_intel_matches[0].state, "rejected");
  assert.equal((supabase.tables.product_intel_review_decisions || []).length, 0);
});

test("differing barcodes cannot be accepted but can be rejected", async () => {
  const all = tables();
  all.product_intel_suggestions[0].pair.confidence = "barcode_conflict";
  const supabase = fakeSupabase(all);
  await assert.rejects(decide(supabase, "confirm"), /barcodes differ/);
  assert.equal((await decide(supabase, "reject")).status, "rejected");
});

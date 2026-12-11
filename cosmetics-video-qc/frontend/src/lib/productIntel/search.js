// Server side of "Search stores": queue a search, read it back, and record what a
// person decides about one suggestion. The worker does the searching
// (backend/product_intel/search.py).
//
// A suggestion is not a match. The offer and match rows are written only here,
// when a person accepts or rejects it, with the same decision and audit rows the
// Review Queue writes.

import { randomUUID } from "node:crypto";

import { CHECK_STALE_AFTER_SEC } from "./checks.js";
import { bumpEpoch } from "./epoch.js";
import { buildDecision } from "./review.js";
import { wakeProductIntelWorker } from "./scanQueue.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIVE = ["queued", "running"];
const SEARCH_COLUMNS =
  "id,own_product_id,status,stores,credits_used,error_message,started_at,finished_at,created_at,heartbeat_at";
const STATE_BY_DECISION = { confirm: "accepted", reject: "rejected" };

export class SearchRequestError extends Error {
  constructor(message, status = 400) {
    super(message);
    // A fixed sentence written here for the person; safe to send to the browser.
    this.userMessage = message;
    this.status = status;
  }
}

async function first(query) {
  const { data, error } = await query;
  if (error) throw error;
  return (data || [])[0] || null;
}

async function must(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data || [];
}

function activeSearch(supabase, productId) {
  return first(
    supabase
      .from("product_intel_searches")
      .select(SEARCH_COLUMNS)
      .eq("own_product_id", productId)
      .in("status", ACTIVE)
      .order("created_at", { ascending: false })
      .limit(1),
  );
}

export async function enqueueSearch({
  supabase,
  userId,
  productId,
  now = Date.now(),
  wake = wakeProductIntelWorker,
}) {
  const missing = () => new SearchRequestError("Product not found.", 404);
  if (!UUID.test(String(productId))) throw missing();
  const product = await first(
    supabase.from("product_intel_own_products").select("id,title").eq("id", productId).limit(1),
  );
  if (!product) throw missing();

  let search = await activeSearch(supabase, product.id);
  const stale =
    search?.status === "running" &&
    now - Date.parse(search.heartbeat_at || search.created_at) > CHECK_STALE_AFTER_SEC * 1000;
  if (stale) {
    const stamp = new Date(now).toISOString();
    await must(
      supabase
        .from("product_intel_searches")
        .update({
          status: "failed",
          error_message: "the worker stopped before the search finished",
          finished_at: stamp,
          updated_at: stamp,
        })
        .eq("id", search.id),
    );
    search = null;
  }

  let created = false;
  if (!search) {
    const stamp = new Date(now).toISOString();
    const row = {
      id: randomUUID(),
      own_product_id: product.id,
      status: "queued",
      requested_by: userId || null,
      stores: [],
      credits_used: 0,
      created_at: stamp,
      updated_at: stamp,
    };
    const { error } = await supabase.from("product_intel_searches").insert(row);
    if (!error) {
      search = row;
      created = true;
    } else {
      // A second click won the race for the one active search per product.
      if (String(error.code || "") !== "23505") throw error;
      search = await activeSearch(supabase, product.id);
      if (!search) throw error;
    }
  }
  const woke = search.status === "queued" ? await wake({ jobIds: [search.id] }) : null;
  return { search, product, created, wake: woke };
}

/** Only what the panel shows; the stored offer and evidence stay on the server. */
function view(row, variants) {
  const offer = row.offer || {};
  const ours = variants.find((variant) => String(variant.id) === String(row.own_variant_id));
  return {
    id: row.id,
    store_id: row.store_id,
    title: offer.title || "Untitled listing",
    url: offer.source_url || null,
    image_url: offer.image_url || null,
    size_text: offer.variant_text || offer.size_text || null,
    price: offer.effective_price_lkr ?? null,
    stock_state: offer.stock_state || null,
    for_size: ours?.size_text || null,
    flags: row.flags || [],
    can_accept: row.pair?.confidence !== "barcode_conflict",
    status: row.status,
  };
}

export async function readSearch({ supabase, searchId, now = Date.now() }) {
  if (!UUID.test(String(searchId))) return null;
  const search = await first(
    supabase.from("product_intel_searches").select(SEARCH_COLUMNS).eq("id", searchId).limit(1),
  );
  if (!search) return null;
  const rows = await must(
    supabase
      .from("product_intel_suggestions")
      .select("id,own_variant_id,store_id,offer,pair,score,flags,status")
      .eq("own_product_id", search.own_product_id)
      .eq("status", "suggested"),
  );
  const variants = await must(
    supabase
      .from("product_intel_own_variants")
      .select("id,size_text")
      .eq("own_product_id", search.own_product_id),
  );
  const suggestions = [...rows]
    .sort((left, right) => Number(right.score || 0) - Number(left.score || 0))
    .map((row) => view(row, variants));

  let waitingForScan = false;
  let queuedForSec = null;
  if (search.status === "queued") {
    queuedForSec = Math.max(0, Math.round((now - Date.parse(search.created_at)) / 1000)) || 0;
    const job = await first(
      supabase.from("product_intel_scan_jobs").select("id").eq("status", "running").limit(1),
    );
    waitingForScan = Boolean(job);
  }
  return { search, suggestions, waiting_for_scan: waitingForScan, queued_for_sec: queuedForSec };
}

/** The saved offer for this listing, written only when no scan has saved it. */
async function offerFor(supabase, suggestion) {
  const find = () =>
    first(
      supabase
        .from("product_intel_offers")
        .select("id")
        .eq("store_id", suggestion.store_id)
        .eq("external_product_id", suggestion.offer.external_product_id)
        .eq("variant_key", suggestion.offer.variant_key || "")
        .limit(1),
    );
  const existing = await find();
  if (existing) return existing.id;
  const id = randomUUID();
  const { error } = await supabase.from("product_intel_offers").insert({ ...suggestion.offer, id });
  if (!error) return id;
  if (String(error.code || "") !== "23505") throw error;
  return (await find()).id;
}

export async function decideSuggestion({ supabase, userId, suggestionId, decision }) {
  const nextState = STATE_BY_DECISION[decision];
  if (!nextState) throw new SearchRequestError("Choose Accept or Reject.");
  const missing = new SearchRequestError("Suggestion not found.", 404);
  if (!UUID.test(String(suggestionId))) throw missing;
  const suggestion = await first(
    supabase.from("product_intel_suggestions").select("*").eq("id", suggestionId).limit(1),
  );
  if (!suggestion) throw missing;
  if (suggestion.status !== "suggested") {
    if (suggestion.status === nextState) {
      return { status: suggestion.status, own_product_id: suggestion.own_product_id, already: true };
    }
    throw new SearchRequestError("This suggestion was already decided.", 409);
  }
  if (decision === "confirm" && suggestion.pair?.confidence === "barcode_conflict") {
    throw new SearchRequestError("The barcodes differ, so this cannot be accepted.", 409);
  }

  const offerId = await offerFor(supabase, suggestion);
  const existing = await first(
    supabase
      .from("product_intel_matches")
      .select("*")
      .eq("own_variant_id", suggestion.own_variant_id)
      .eq("store_id", suggestion.store_id)
      .eq("offer_id", offerId)
      .limit(1),
  );
  const stamp = new Date().toISOString();
  const match = existing || {
    id: randomUUID(),
    own_variant_id: suggestion.own_variant_id,
    store_id: suggestion.store_id,
    offer_id: offerId,
    state: "pending",
    ...suggestion.pair,
    created_at: stamp,
    updated_at: stamp,
  };
  // An earlier decision by a person on this pair stands.
  const settled = Boolean(existing?.reviewed_by) && existing.state !== "pending";
  if (!settled) {
    const { matchUpdate, audit } = buildDecision({ match, decision, reviewerId: userId });
    if (existing) {
      await must(supabase.from("product_intel_matches").update(matchUpdate).eq("id", match.id));
    } else {
      // Inserted already decided, so no rule can reach it while it is pending.
      const { error } = await supabase.from("product_intel_matches").insert({ ...match, ...matchUpdate });
      if (error) throw error;
    }
    const { error } = await supabase.from("product_intel_review_decisions").insert(audit);
    if (error) throw error;
  }
  let status = nextState;
  if (settled) status = existing.state === "accepted" ? "accepted" : "rejected";
  await must(
    supabase
      .from("product_intel_suggestions")
      .update({ status, match_id: match.id, decided_by: userId, decided_at: stamp, updated_at: stamp })
      .eq("id", suggestion.id),
  );
  await bumpEpoch(supabase, "suggestion_decision");
  return { status, own_product_id: suggestion.own_product_id, kept_earlier: settled };
}

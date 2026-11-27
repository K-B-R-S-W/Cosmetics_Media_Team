// One matching mode: only verified data counts.
export const STRICT = "strict";

const ACCEPTED_CONFIDENCE = new Set(["barcode_verified", "confirmed"]);

// The all-zero UUID the decision table stores for a rule, because its
// reviewer_id is NOT NULL. It never identifies a person.
export const SYSTEM_REVIEWER_ID = "00000000-0000-0000-0000-000000000000";

/** A decision made by an automatic rule, never by a person. */
export function isSystemDecision(match) {
  return Boolean(match?.system_rule) || String(match?.reviewed_by || "").startsWith("system:");
}

/** Legacy `?trust=expanded` bookmarks silently read as the single mode. */
export function normaliseTrustMode() {
  return STRICT;
}

export function acceptsMatch(match) {
  const state = String(match?.state || "");
  const confidence = String(match?.confidence || "");
  return state === "accepted" && ACCEPTED_CONFIDENCE.has(confidence);
}

function parseTime(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function isStale(observedAt, now = new Date()) {
  const moment = parseTime(observedAt);
  if (!moment) return false;
  return now.getTime() - moment.getTime() >= 7 * 24 * 60 * 60 * 1000;
}

function storeHasCompleteFull(store) {
  if (store?.has_complete_full_scan !== undefined) {
    return Boolean(store.has_complete_full_scan);
  }
  return String(store?.status || "") === "complete" && String(store?.scope || "") === "full_catalogue";
}

export function allStoresComplete(storeHealth = []) {
  return storeHealth.length > 0 && storeHealth.every(storeHasCompleteFull);
}

export function recordStatus(ownVariant, matches = [], { storeHealth = [], exclusionReason = null } = {}) {
  if (exclusionReason) return { status: "excluded", cause: exclusionReason };
  const list = matches.filter(Boolean);
  if (list.some((match) => acceptsMatch(match))) {
    return { status: "matched", cause: null };
  }
  const pending = list.filter((match) => String(match.state || "") === "pending");
  if (pending.length) {
    if (pending.some((match) => String(match.reason || "") === "edition_unverified")) {
      return { status: "could_not_verify", cause: "edition_unverified" };
    }
    return { status: "could_not_verify", cause: "candidate" };
  }
  if (!allStoresComplete(storeHealth)) {
    return { status: "could_not_verify", cause: "store_not_complete" };
  }
  return { status: "no_comparable_offer", cause: null };
}

export function availableOffer(offer, match, { now = new Date() } = {}) {
  if (!offer || !match || !acceptsMatch(match)) return null;
  if (offer.removed_at) return null;
  if (String(offer.stock_state || "") !== "in_stock") return null;
  const price = Number(offer.effective_price_lkr);
  if (!Number.isFinite(price) || price <= 0) return null;
  if (String(offer.currency || "LKR").toUpperCase() !== "LKR") return null;
  const edition = match?.evidence?.edition?.relation;
  if (edition !== "same" && edition !== "not_stated") return null;
  return {
    offer,
    match,
    price_lkr: price,
    stale: isStale(offer.observed_at, now),
  };
}

export function availableOffersForRecord(matches, offersById, options = {}) {
  const result = [];
  for (const match of matches || []) {
    const offer = offersById[String(match.offer_id)];
    const available = availableOffer(offer, match, options);
    if (available) result.push(available);
  }
  return result;
}

export function cheapestAvailable(matches, offersById, options = {}) {
  const available = availableOffersForRecord(matches, offersById, options);
  return available.length ? available.reduce((best, item) => (item.price_lkr < best.price_lkr ? item : best)) : null;
}

export function priceRatio(ourPrice, competitorPrice) {
  const ours = Number(ourPrice);
  const theirs = Number(competitorPrice);
  if (!Number.isFinite(ours) || !Number.isFinite(theirs) || ours <= 0 || theirs <= 0) {
    return null;
  }
  return theirs / ours;
}

export function pricePosition(ratio, tolerance = 0.02) {
  if (ratio < 1 - tolerance) return "competitor_cheaper";
  if (ratio > 1 + tolerance) return "we_cheapest";
  return "tie";
}

function pct(count, denominator) {
  return denominator ? Math.round((count * 100) / denominator * 100) / 100 : null;
}

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function computeVerification(matches = [], { storeHealth = [] } = {}) {
  const verification = { barcode: 0, rule: 0, reviewer: 0, total: 0, byStore: {} };
  const seen = new Set();
  for (const match of matches) {
    if (!acceptsMatch(match)) continue;
    const key = String(match.id ?? `${match.own_variant_id}:${match.offer_id}`);
    if (seen.has(key)) continue;
    seen.add(key);
    verification.total += 1;
    // A system decision is identified by its rule, never by reviewed_by: the
    // decision table's reviewer_id is NOT NULL, so rules store an all-zero
    // sentinel there. A sentinel must count as a rule, never as a person.
    if (String(match.confidence || "") === "barcode_verified") verification.barcode += 1;
    else if (isSystemDecision(match)) verification.rule += 1;
    else verification.reviewer += 1;
    const matchStore = String(match.store_id || "");
    if (matchStore) verification.byStore[matchStore] = (verification.byStore[matchStore] || 0) + 1;
  }
  // Count only stores that actually exist, so a stray match cannot inflate the
  // denominator, and use the store list as the denominator when it is known.
  const knownStores = storeHealth.map((row) => String(row.store_id));
  const contributing = Object.keys(verification.byStore).filter(
    (storeId) => verification.byStore[storeId] > 0 && (!knownStores.length || knownStores.includes(storeId)),
  );
  verification.stores_with_verified = contributing.length;
  verification.stores_total = knownStores.length || contributing.length;
  return verification;
}

export function computeKpis(
  ownVariants = [],
  matchesByOwn = {},
  offersById = {},
  {
    trustMode = STRICT,
    storeHealth = [],
    storeIds = [],
    exclusionReasons = {},
    tolerance = 0.02,
    now = new Date(),
    allMatches = null,
  } = {},
) {
  const mode = normaliseTrustMode(trustMode);
  const healthById = Object.fromEntries(storeHealth.map((row) => [String(row.store_id), row]));
  const health = storeIds.length
    ? storeIds.map((storeId) => healthById[String(storeId)] || {
        store_id: String(storeId),
        has_complete_full_scan: false,
      })
    : storeHealth;

  const statuses = {};
  const ratios = [];
  const storeRatios = Object.fromEntries(health.map((row) => [String(row.store_id), []]));
  const causes = {};
  let matched = 0;
  let couldNotVerify = 0;
  let noComparable = 0;
  let excluded = 0;
  let staleOffers = 0;
  let oldestObserved = null;

  for (const variant of ownVariants) {
    const variantId = String(variant.id);
    const matches = matchesByOwn[variantId] || [];
    const { status, cause } = recordStatus(variant, matches, {
      trustMode: mode,
      storeHealth: health,
      exclusionReason: exclusionReasons[variantId] || variant.exclusion_reason,
    });
    statuses[variantId] = status;
    if (status === "excluded") {
      excluded += 1;
      continue;
    }
    if (status === "could_not_verify") {
      couldNotVerify += 1;
      causes[cause || "unknown"] = (causes[cause || "unknown"] || 0) + 1;
      continue;
    }
    if (status === "no_comparable_offer") {
      noComparable += 1;
      continue;
    }
    matched += 1;
    const available = availableOffersForRecord(matches, offersById, {
      trustMode: mode,
      now,
    });
    if (!available.length) continue;
    const best = available.reduce((winner, item) => (item.price_lkr < winner.price_lkr ? item : winner));
    const ratio = priceRatio(variant.effective_price_lkr, best.price_lkr);
    if (ratio === null) continue;
    ratios.push(ratio);
    for (const item of available) {
      const storeId = String(item.offer.store_id || "");
      const itemRatio = priceRatio(variant.effective_price_lkr, item.price_lkr);
      if (itemRatio !== null) {
        storeRatios[storeId] = storeRatios[storeId] || [];
        storeRatios[storeId].push(itemRatio);
      }
      const observed = parseTime(item.offer.observed_at);
      if (observed && (!oldestObserved || observed < oldestObserved)) oldestObserved = observed;
      if (item.stale) staleOffers += 1;
    }
  }

  const total = ownVariants.length;
  const eligible = total - excluded;
  const cheaper = ratios.filter((ratio) => pricePosition(ratio, tolerance) === "competitor_cheaper").length;
  const ties = ratios.filter((ratio) => pricePosition(ratio, tolerance) === "tie").length;
  const weCheapest = ratios.filter((ratio) => pricePosition(ratio, tolerance) === "we_cheapest").length;
  const availableCount = ratios.length;

  // Verification is a property of the match table, not of whatever page of own
  // variants this call happened to receive. Counting it from `matchesByOwn`
  // made the header read "0 of 0 stores" whenever the variant list was short or
  // filtered, which is the banner bug. `allMatches` is the full verified list
  // when the caller has it; otherwise the per-variant map is still used.
  const verification = allMatches
    ? computeVerification(allMatches, { storeHealth })
    : computeVerification(
        Object.values(matchesByOwn).flatMap((list) => list || []),
        { storeHealth },
      );

  const storeBars = Object.entries(storeRatios).map(([storeId, values]) => ({
    store_id: storeId,
    available: values.length,
    competitor_cheaper: values.filter((ratio) => pricePosition(ratio, tolerance) === "competitor_cheaper").length,
    tie: values.filter((ratio) => pricePosition(ratio, tolerance) === "tie").length,
    we_cheapest: values.filter((ratio) => pricePosition(ratio, tolerance) === "we_cheapest").length,
    verified: verification.byStore[storeId] || 0,
    low_sample: values.length > 0 && values.length < 10,
    no_offers: values.length === 0,
  }));

  const result = {
    trust_mode: mode,
    tolerance,
    totals: {
      all_records: total,
      eligible,
      matched,
      matched_with_available_offer: availableCount,
      matched_none_available: matched - availableCount,
      no_comparable_offer: noComparable,
      could_not_verify: couldNotVerify,
      excluded,
    },
    matching_coverage: { count: matched, denominator: eligible, pct: pct(matched, eligible) },
    price_position: {
      competitor_cheaper: cheaper,
      tie: ties,
      we_cheapest: weCheapest,
      denominator: availableCount,
      competitor_cheaper_pct: pct(cheaper, availableCount),
      tie_pct: pct(ties, availableCount),
      we_cheapest_pct: pct(weCheapest, availableCount),
    },
    competitor_price_index: ratios.length ? Math.round(median(ratios) * 100 * 100) / 100 : null,
    no_comparable_offer_pct: pct(noComparable, eligible),
    could_not_verify_pct: pct(couldNotVerify, eligible),
    excluded_pct: pct(excluded, total),
    causes,
    store_bars: storeBars,
    verification,
    stale_offers: staleOffers,
    oldest_data_age_days: oldestObserved
      ? Math.floor((now.getTime() - oldestObserved.getTime()) / (24 * 60 * 60 * 1000))
      : null,
    statuses,
  };

  if (cheaper + ties + weCheapest !== availableCount) {
    throw new Error("price-position rows do not add up to A");
  }
  if (matched + noComparable + couldNotVerify + excluded !== total) {
    throw new Error("record statuses do not partition all records");
  }
  result.checks = { partition_ok: true, price_position_ok: true };
  return result;
}

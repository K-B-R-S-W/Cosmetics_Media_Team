import { cachedRequest, invalidate } from "./cache.js";

async function request(url, options = {}) {
  const response = await fetch(url, {
    headers: { "content-type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const message =
      payload?.error ||
      payload?.message ||
      (response.status === 401 ? "Your session expired. Sign in again." : "Request failed.");
    const error = new Error(message);
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

function withQuery(path, params) {
  const search = params instanceof URLSearchParams ? params : new URLSearchParams(params || {});
  const query = search.toString();
  return query ? `${path}?${query}` : path;
}

/**
 * The payload inside a cache envelope.
 *
 * CHECKPOINT 13 D15.3: every GET above returns the CACHE entry
 * `{ data, status, at }`, not the endpoint payload. Callers that go through
 * `useCachedResource` hand the envelope over (the hook unwraps it), but a caller
 * that does `const payload = await getThing()` receives the ENVELOPE and must
 * unwrap it. Two call sites did not, and both read `undefined`:
 *
 *   * `PriceComparisonTab.loadOffers` read `payload.variants`, so the detail call
 *     never populated the expanded row — the blank-offers bug;
 *   * the Review Queue badge read `payload.pages` / `payload.total`, so it showed 0
 *     while the queue had 200.
 *
 * This helper makes the unwrap explicit and one line, so the next direct caller
 * cannot make the same assumption twice.
 */
export function unwrapCached(result) {
  return result?.data ?? result;
}

/**
 * Cache a GET by endpoint + params. `mode: "background"` returns the stale
 * entry immediately while refreshing; `force` bypasses freshness for a manual
 * refresh. POSTs are never cached and invalidate what they change.
 */
async function cachedGet(url, { ttlMs, force = false, mode = "blocking" } = {}) {
  return cachedRequest(
    url,
    (signal) => request(url, { signal }),
    { ttlMs, force, background: mode === "background" },
  );
}

export function getOverview(params = {}, options = {}) {
  return cachedGet(withQuery("/api/product-intel/overview", params), options);
}

export function getPrices(params = {}, options = {}) {
  return cachedGet(withQuery("/api/product-intel/prices", params), options);
}

/** The whole compact catalogue for client-side filtering. One mode only. */
export function getPricesSnapshot(options = {}) {
  return cachedGet(
    withQuery("/api/product-intel/prices", { snapshot: "1" }),
    { ttlMs: 120_000, ...options },
  );
}

export function getProductOffers(productId, options = {}) {
  return cachedGet(
    `/api/product-intel/prices/${encodeURIComponent(productId)}`,
    { ttlMs: 120_000, ...options },
  );
}

export function getBrands(params = {}, options = {}) {
  return cachedGet(withQuery("/api/product-intel/brands", params), options);
}

export function getChanges(params = {}, options = {}) {
  return cachedGet(withQuery("/api/product-intel/changes", params), options);
}

export function getReview(params = {}, options = {}) {
  return cachedGet(withQuery("/api/product-intel/review", params), options);
}

export async function postReview(id, body) {
  const result = await request(`/api/product-intel/review/${id}`, {
    method: "POST",
    body: JSON.stringify(body),
  });
  invalidate("/api/product-intel/review");
  invalidate("/api/product-intel/overview");
  invalidate("/api/product-intel/prices");
  return result;
}

/** Undo a decision an automatic rule made. */
export async function undoRuleDecision(id) {
  const result = await request(`/api/product-intel/review/${id}/undo`, {
    method: "POST",
    body: JSON.stringify({}),
  });
  invalidate("/api/product-intel/review");
  invalidate("/api/product-intel/overview");
  invalidate("/api/product-intel/prices");
  return result;
}

export function getStores(options = {}) {
  return cachedGet("/api/product-intel/stores", { ttlMs: 30_000, ...options });
}

export function getEstimate() {
  return request("/api/product-intel/scans/estimate");
}

export async function startScan(body) {
  const result = await request("/api/product-intel/scans", {
    method: "POST",
    body: JSON.stringify(body),
  });
  invalidate("/api/product-intel/stores");
  return result;
}

export function getScan(id) {
  return request(`/api/product-intel/scans/${id}`);
}

export async function stopScan(id) {
  const result = await request(`/api/product-intel/scans/${id}/stop`, {
    method: "POST",
    body: JSON.stringify({}),
  });
  invalidate("/api/product-intel/stores");
  return result;
}

export function getVersion() {
  return request("/api/product-intel/version");
}

/** "Check price": queue one product, by id or by a cosmetics.lk link. */
export function startPriceCheck(body) {
  return request("/api/product-intel/checks", { method: "POST", body: JSON.stringify(body) });
}

/** Never cached: this is the live progress of one check. */
export function getPriceCheck(checkId) {
  return request(`/api/product-intel/checks/${encodeURIComponent(checkId)}`);
}

export function startStoreSearch(body) {
  return request("/api/product-intel/searches", { method: "POST", body: JSON.stringify(body) });
}

/** Never cached: this is the live progress of one search. */
export function getStoreSearch(searchId) {
  return request(`/api/product-intel/searches/${encodeURIComponent(searchId)}`);
}

export function decideSuggestion(suggestionId, decision) {
  return request(`/api/product-intel/suggestions/${encodeURIComponent(suggestionId)}`, {
    method: "POST",
    body: JSON.stringify({ decision }),
  });
}

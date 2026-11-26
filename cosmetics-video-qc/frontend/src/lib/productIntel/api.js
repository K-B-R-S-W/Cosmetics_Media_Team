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

export function getOverview(params = {}) {
  return request(withQuery("/api/product-intel/overview", params));
}

export function getPrices(params = {}) {
  return request(withQuery("/api/product-intel/prices", params));
}

export function getProductOffers(productId, trust = "strict") {
  return request(
    withQuery(`/api/product-intel/prices/${encodeURIComponent(productId)}`, { trust }),
  );
}

export function getBrands(params = {}) {
  return request(withQuery("/api/product-intel/brands", params));
}

export function getChanges(params = {}) {
  return request(withQuery("/api/product-intel/changes", params));
}

export function getReview(params = {}) {
  return request(withQuery("/api/product-intel/review", params));
}

export function postReview(id, body) {
  return request(`/api/product-intel/review/${id}`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function getStores() {
  return request("/api/product-intel/stores");
}

export function getEstimate() {
  return request("/api/product-intel/scans/estimate");
}

export function startScan(body) {
  return request("/api/product-intel/scans", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function getScan(id) {
  return request(`/api/product-intel/scans/${id}`);
}

export function stopScan(id) {
  return request(`/api/product-intel/scans/${id}/stop`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

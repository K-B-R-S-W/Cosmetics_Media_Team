/**
 * P17 — admin-key plumbing shared by the Social KPI tab and the CSV importer.
 *
 * The key is entered in the UI and kept in React state only; it is never written to
 * localStorage, cookies or the URL. These helpers only translate the write routes'
 * refusals into copy an operator can act on.
 */

export const ADMIN_KEY_HEADER = "x-admin-key";

/** The status codes the write routes return, mapped to plain copy. */
export function adminKeyErrorMessage(status, payload = {}) {
  if (status === 403) return "Admin key is wrong";
  if (status === 503) return "Admin key is not configured on the server";
  if (status === 429) {
    const raw = payload?.retryAfter ?? payload?.retry_after ?? payload?.retryAfterSeconds ?? 60;
    const seconds = Math.max(1, Math.round(Number(raw) || 60));
    return `Too many attempts, wait ${seconds} seconds`;
  }
  return payload?.error || "The request failed";
}

/** Add x-admin-key only when a key is present; reading endpoints never need it. */
export function withAdminKey(headers, adminKey) {
  const key = String(adminKey || "").trim();
  return key ? { ...headers, [ADMIN_KEY_HEADER]: key } : { ...headers };
}

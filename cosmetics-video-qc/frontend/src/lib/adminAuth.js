import { createHash, timingSafeEqual } from "node:crypto";

export const ADMIN_HEADER = "x-admin-key";
export const MIN_ADMIN_KEY_LENGTH = 24;

let warnedShortAdminKey = false;

function rejectShortAdminKey() {
  if (!warnedShortAdminKey) {
    warnedShortAdminKey = true;
    console.warn(
      `ADMIN_OVERRIDE_KEY is shorter than ${MIN_ADMIN_KEY_LENGTH} characters; admin authorization is unavailable.`,
    );
  }
  return "";
}

export function constantTimeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const leftDigest = createHash("sha256").update(left, "utf8").digest();
  const rightDigest = createHash("sha256").update(right, "utf8").digest();
  return timingSafeEqual(leftDigest, rightDigest);
}

export function resolveAdminOverrideKey(localEnv = {}) {
  const configured = process.env.ADMIN_OVERRIDE_KEY;
  if (configured) {
    return configured.length >= MIN_ADMIN_KEY_LENGTH ? configured : rejectShortAdminKey();
  }
  if (process.env.NODE_ENV === "development" && !process.env.VERCEL) {
    const localKey = typeof localEnv.ADMIN_OVERRIDE_KEY === "string" ? localEnv.ADMIN_OVERRIDE_KEY : "";
    if (localKey && localKey.length < MIN_ADMIN_KEY_LENGTH) return rejectShortAdminKey();
    return localKey;
  }
  return "";
}

export function adminClientFingerprint(request) {
  const forwarded = request.headers.get("x-forwarded-for") || request.headers.get("x-real-ip") || "unknown";
  const clientAddress = forwarded.split(",", 1)[0].trim().slice(0, 128);
  const userAgent = (request.headers.get("user-agent") || "unknown").slice(0, 256);
  return createHash("sha256").update(`${clientAddress}\n${userAgent}`, "utf8").digest("hex");
}

export async function consumeAdminAuthAttempt(supabase, { fingerprint, success }) {
  const { data, error } = await supabase.rpc("record_admin_auth_attempt", {
    p_fingerprint: fingerprint,
    p_success: success,
  });
  if (error) return { allowed: false, status: 503, error: "Admin rate limit unavailable" };
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || row.allowed !== true) {
    return {
      allowed: false,
      status: 429,
      error: "Too many admin authorization attempts",
      retryAfter: Math.max(1, Number(row?.retry_after_seconds || 60)),
    };
  }
  return { allowed: true };
}

export async function authorizeAdminRequest(request, { localEnv = {}, rateLimit = null } = {}) {
  const expected = resolveAdminOverrideKey(localEnv);
  if (!expected) return { ok: false, status: 503, error: "Admin authorization unavailable" };
  const provided = request.headers.get(ADMIN_HEADER) || "";
  const valid = constantTimeEqual(provided, expected);
  if (rateLimit) {
    const decision = await rateLimit({ fingerprint: adminClientFingerprint(request), success: valid });
    if (!decision.allowed) {
      return {
        ok: false,
        status: decision.status || 429,
        error: decision.error || "Too many admin authorization attempts",
        retryAfter: decision.retryAfter,
      };
    }
  }
  if (!valid) return { ok: false, status: 403, error: "Admin authorization failed" };
  return { ok: true, status: 200, error: null };
}

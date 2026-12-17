/**
 * Department access: who may open which page and call which API.
 *
 * One map for the middleware, the route handlers and the UI. Dependency-free on
 * purpose: it is imported by the edge middleware and by "use client" components.
 *
 * `access` is { owner, department, enforced }, resolved once per request by the
 * middleware and handed on in the ACCESS_HEADER request header.
 */

export const ACCESS_HEADER = "x-app-access";
export const NO_ACCESS_PATH = "/no-access";

export const DEPARTMENTS = Object.freeze([
  { id: "it", label: "IT" },
  { id: "marketing", label: "Digital Marketing" },
  { id: "purchasing", label: "Purchasing" },
]);

const DEPARTMENT_AREAS = Object.freeze({
  it: Object.freeze([
    "dashboard_marketing", "dashboard_product", "analyzer", "trends", "competitors",
    "product_intel", "settings_content", "settings_admin",
  ]),
  marketing: Object.freeze(["dashboard_marketing", "analyzer", "trends", "competitors", "settings_content"]),
  purchasing: Object.freeze(["dashboard_product", "product_intel"]),
});

const OWNER_ONLY = "owner";
const SIGNED_IN = "signed-in";
const ANY_DEPARTMENT = "any-department";

/**
 * [path prefix, rule]. A prefix matches itself and anything below it ("/api/trends",
 * "/api/trends/items"), never a sibling ("/api/trends-old"). The first match wins, so
 * the narrower settings rules come before "/api/settings".
 *
 * A new page or API route must be added here; tests/access.test.mjs fails otherwise.
 */
export const ROUTE_RULES = Object.freeze([
  ["/team", OWNER_ONLY],
  ["/api/team", OWNER_ONLY],
  [NO_ACCESS_PATH, SIGNED_IN],
  ["/_next", SIGNED_IN],
  ["/api/health/detail", SIGNED_IN],
  ["/api/activity/heartbeat", SIGNED_IN],
  ["/analyzer", "analyzer"],
  ["/api/analyze", "analyzer"],
  ["/api/prediction", "analyzer"],
  ["/api/what-if", "analyzer"],
  ["/api/dashboard", "dashboard_marketing"],
  ["/trends", "trends"],
  ["/api/trends", "trends"],
  ["/competitors", "competitors"],
  ["/api/competitors", "competitors"],
  ["/product-intel", "product_intel"],
  ["/api/product-intel", "product_intel"],
  ["/settings", "settings_content"],
  ["/api/settings/keys", "settings_admin"],
  ["/api/settings/costs", "settings_admin"],
  ["/api/settings/competitors", "settings_admin"],
  ["/api/settings/qc-ai-findings", "settings_content"],
  ["/api/settings", "settings_content"],
]);

function under(pathname, prefix) {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/** The rule for a path, or null when nobody classified it. */
export function ruleForPath(pathname) {
  const path = String(pathname || "/");
  if (path === "/") return ANY_DEPARTMENT;
  const match = ROUTE_RULES.find(([prefix]) => under(path, prefix));
  return match ? match[1] : null;
}

export function isDepartment(value) {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(DEPARTMENT_AREAS, value);
}

export function parseOwnerEmails(raw) {
  return String(raw || "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);
}

export function isOwnerUser(user, ownerEmailsRaw) {
  const email = String(user?.email || "").trim().toLowerCase();
  if (!email || !user.email_confirmed_at) return false;
  return parseOwnerEmails(ownerEmailsRaw).includes(email);
}

export function isBanned(user, now = Date.now()) {
  const until = Date.parse(user?.banned_until || "");
  return Number.isFinite(until) && until > now;
}

export function resolveAccess(user, { ownerEmails, enforced }) {
  // app_metadata is writable only with the service-role key. user_metadata is
  // writable by the user themselves and must never be read for this.
  const department = user?.app_metadata?.department;
  return {
    owner: isOwnerUser(user, ownerEmails),
    department: isDepartment(department) ? department : null,
    enforced: enforced === true,
  };
}

/** May this person use this area? No `access` at all means no middleware ran (unit tests). */
export function can(access, area) {
  if (!access) return area !== OWNER_ONLY;
  if (access.owner) return true;
  if (area === OWNER_ONLY) return false;
  if (!access.enforced) return true;
  if (!isDepartment(access.department)) return false;
  return DEPARTMENT_AREAS[access.department].includes(area);
}

/**
 * The routing decision for a signed-in request.
 * Returns { type: "next" } | { type: "redirect", to } | { type: "json", status, body }.
 */
export function authorizePath(pathname, access) {
  const path = String(pathname || "/");
  const api = under(path, "/api");
  const rule = ruleForPath(path);
  const hasHome = access.owner || !access.enforced || isDepartment(access.department);

  // Owner-only holds whether or not department access is switched on, and whatever
  // the casing of the path.
  const ownerOnly = rule === OWNER_ONLY || ruleForPath(path.toLowerCase()) === OWNER_ONLY;
  let allowed;
  if (ownerOnly) allowed = access.owner;
  else if (rule === SIGNED_IN) allowed = !(path === NO_ACCESS_PATH && hasHome);
  else if (access.owner || !access.enforced) allowed = true;
  else if (rule === ANY_DEPARTMENT) allowed = hasHome;
  else if (rule === null) allowed = false;
  else allowed = can(access, rule);

  if (allowed) return { type: "next" };
  if (api) {
    return { type: "json", status: 403, body: { error: "You do not have access to this area" } };
  }
  return { type: "redirect", to: hasHome ? "/" : NO_ACCESS_PATH };
}

export function encodeAccess(access) {
  return JSON.stringify({ owner: access.owner, department: access.department, enforced: access.enforced });
}

export function decodeAccess(value) {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value);
    return {
      owner: parsed?.owner === true,
      department: isDepartment(parsed?.department) ? parsed.department : null,
      enforced: parsed?.enforced === true,
    };
  } catch {
    return null;
  }
}

/** The access the middleware attached to this request, or null. */
export function accessFromRequest(request) {
  return decodeAccess(request?.headers?.get?.(ACCESS_HEADER));
}

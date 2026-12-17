import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  ACCESS_HEADER,
  authorizePath,
  can,
  decodeAccess,
  encodeAccess,
  isBanned,
  resolveAccess,
  ruleForPath,
} from "../src/lib/access.js";
import { createSwitchReader, SWITCH_TTL_MS } from "../src/lib/departmentSwitch.js";
import { evaluateRequest, isPublicPath } from "../src/lib/supabaseAuthMiddleware.js";

const on = (department) => ({ owner: false, department, enforced: true });
const off = (department = null) => ({ owner: false, department, enforced: false });
const OWNER = { owner: true, department: null, enforced: true };

const MATRIX = [
  // path, it, marketing, purchasing
  ["/", true, true, true],
  ["/analyzer", true, true, false],
  ["/api/analyze", true, true, false],
  ["/api/analyze/abc/report/pdf", true, true, false],
  ["/api/prediction/calibration", true, true, false],
  ["/api/what-if", true, true, false],
  ["/api/dashboard", true, true, false],
  ["/api/dashboard/growth", true, true, false],
  ["/trends", true, true, false],
  ["/api/trends/items", true, true, false],
  ["/competitors", true, true, false],
  ["/competitors/report/123", true, true, false],
  ["/api/competitors/check", true, true, false],
  ["/product-intel", true, false, true],
  ["/api/product-intel/scans", true, false, true],
  ["/api/product-intel/dashboard", true, false, true],
  ["/settings", true, true, false],
  ["/api/settings", true, true, false],
  ["/api/settings/qc-ai-findings", true, true, false],
  ["/api/settings/keys", true, false, false],
  ["/api/settings/keys/test-youtube", true, false, false],
  ["/api/settings/costs", true, false, false],
  ["/api/settings/competitors", true, false, false],
  ["/api/settings/competitors/9/impact", true, false, false],
  ["/api/health/detail", true, true, true],
  ["/api/activity/heartbeat", true, true, true],
  ["/team", false, false, false],
  ["/api/team/users", false, false, false],
  ["/api/team/time", false, false, false],
];

for (const [pathname, it, marketing, purchasing] of MATRIX) {
  test(`department access: ${pathname}`, () => {
    const expected = { it, marketing, purchasing };
    for (const [department, allowed] of Object.entries(expected)) {
      const decision = authorizePath(pathname, on(department));
      assert.equal(decision.type === "next", allowed, `${department} -> ${pathname}`);
    }
    assert.equal(authorizePath(pathname, OWNER).type, "next", `owner -> ${pathname}`);
  });
}

test("a refused API answers 403 JSON and a refused page redirects home", () => {
  assert.equal(authorizePath("/api/analyze", on("purchasing")).status, 403);
  assert.deepEqual(authorizePath("/analyzer", on("purchasing")), { type: "redirect", to: "/" });
});

test("with the switch off everyone keeps today's access, except the Team page", () => {
  for (const [pathname] of MATRIX) {
    const teamOnly = pathname.includes("/team");
    assert.equal(authorizePath(pathname, off()).type === "next", !teamOnly, pathname);
  }
});

test("no department with the switch on reaches only the no-access page", () => {
  assert.deepEqual(authorizePath("/", on(null)), { type: "redirect", to: "/no-access" });
  assert.deepEqual(authorizePath("/settings", on(null)), { type: "redirect", to: "/no-access" });
  assert.equal(authorizePath("/api/competitors", on(null)).status, 403);
  assert.equal(authorizePath("/no-access", on(null)).type, "next");
  assert.deepEqual(authorizePath("/no-access", on("it")), { type: "redirect", to: "/" });
});

test("an unclassified path is denied to departments", () => {
  assert.equal(ruleForPath("/api/brand-new-thing"), null);
  assert.equal(authorizePath("/api/brand-new-thing", on("it")).status, 403);
  assert.equal(authorizePath("/api/trends-old", on("marketing")).status, 403);
});

test("owner-only paths ignore the switch and the casing", () => {
  for (const pathname of ["/team", "/Team", "/api/TEAM/users", "/api/team/time"]) {
    assert.notEqual(authorizePath(pathname, off("it")).type, "next", pathname);
    assert.notEqual(authorizePath(pathname, on("it")).type, "next", pathname);
  }
});

test("owner needs a confirmed email from OWNER_EMAILS; department comes only from app_metadata", () => {
  const options = { ownerEmails: " Boss@Example.com ", enforced: true };
  assert.equal(resolveAccess({ email: "boss@example.com", email_confirmed_at: "2026-01-01" }, options).owner, true);
  assert.equal(resolveAccess({ email: "boss@example.com" }, options).owner, false);
  assert.equal(resolveAccess({ email: "x@example.com", email_confirmed_at: "2026-01-01" }, options).owner, false);
  assert.equal(resolveAccess({ email: "boss@example.com", email_confirmed_at: "x" }, { enforced: true }).owner, false);
  assert.equal(resolveAccess({ user_metadata: { department: "it" } }, options).department, null);
  assert.equal(resolveAccess({ app_metadata: { department: "admin" } }, options).department, null);
  assert.equal(resolveAccess({ app_metadata: { department: "it" } }, options).department, "it");
});

test("can() for UI areas", () => {
  assert.equal(can(on("marketing"), "settings_admin"), false);
  assert.equal(can(on("marketing"), "dashboard_product"), false);
  assert.equal(can(on("purchasing"), "dashboard_marketing"), false);
  assert.equal(can(off(), "settings_admin"), true);
  assert.equal(can(off("it"), "owner"), false);
  assert.equal(can(null, "owner"), false);
});

test("the access header round-trips and rejects junk", () => {
  assert.deepEqual(decodeAccess(encodeAccess(on("purchasing"))), on("purchasing"));
  assert.equal(decodeAccess("not json"), null);
  assert.equal(decodeAccess(null), null);
});

test("a blocked user is recognised", () => {
  const now = Date.parse("2026-12-17T00:00:00Z");
  assert.equal(isBanned({ banned_until: "2126-01-01T00:00:00Z" }, now), true);
  assert.equal(isBanned({ banned_until: "2020-01-01T00:00:00Z" }, now), false);
  assert.equal(isBanned({}, now), false);
});

test("evaluateRequest applies access only to signed-in, non-public requests", () => {
  const user = { id: "u" };
  assert.equal(evaluateRequest({ pathname: "/api/analyze", user, access: on("purchasing") }).status, 403);
  assert.equal(evaluateRequest({ pathname: "/login", user, access: on(null) }).type, "next");
  assert.equal(evaluateRequest({ pathname: "/analyzer", user: null }).type, "redirect");
});

test("the middleware strips a client-supplied access header before anything else", () => {
  const source = fs.readFileSync(new URL("../src/middleware.js", import.meta.url), "utf8");
  const strip = source.indexOf("request.headers.delete(ACCESS_HEADER)");
  assert.ok(strip > 0 && strip < source.indexOf("isPublicPath(pathname)) {"));
  assert.equal(ACCESS_HEADER, "x-app-access");
});

test("every page and API route in src/app is classified", () => {
  const root = fileURLToPath(new URL("../src/app/", import.meta.url));
  const unclassified = [];
  let seen = 0;
  for (const entry of fs.readdirSync(root, { recursive: true })) {
    const file = String(entry).split(path.sep).join("/");
    if (!/(^|\/)(page\.jsx|route\.js)$/.test(file)) continue;
    const dir = file.replace(/(^|\/)(page\.jsx|route\.js)$/, "");
    const pathname = `/${dir.replace(/\[[^\]]+\]/g, "sample")}`;
    seen += 1;
    if (!isPublicPath(pathname) && ruleForPath(pathname) === null) unclassified.push(pathname);
  }
  assert.ok(seen > 50);
  assert.deepEqual(unclassified, [], "add these to ROUTE_RULES in src/lib/access.js");
});

test("switch: missing row is off, a stored true is on, and the value is cached", async () => {
  let rows = [];
  let calls = 0;
  let clock = 1000;
  const read = createSwitchReader({
    now: () => clock,
    env: () => ({ url: "https://x.test", key: "k" }),
    fetchImpl: async () => { calls += 1; return { ok: true, json: async () => rows }; },
  });
  assert.equal(await read(), false);
  rows = [{ value: { enabled: true } }];
  assert.equal(await read(), false);
  assert.equal(calls, 1);
  clock += SWITCH_TTL_MS + 1;
  assert.equal(await read(), true);
});

test("switch: a failed read keeps the last value, and assumes on when there is none", async () => {
  let fail = true;
  let clock = 1000;
  const read = createSwitchReader({
    now: () => clock,
    env: () => ({ url: "https://x.test", key: "k" }),
    fetchImpl: async () => {
      if (fail) throw new Error("down");
      return { ok: true, json: async () => [] };
    },
  });
  assert.equal(await read(), true);
  fail = false;
  assert.equal(await read(), false);
  fail = true;
  clock += SWITCH_TTL_MS + 1;
  assert.equal(await read(), false);
});

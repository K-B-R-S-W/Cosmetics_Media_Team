/**
 * RUN 11 / F-06: an expired session is a sign-out, not a data error.
 *
 * The dashboard treated a 401 like any failed request: it showed "Authentication
 * required" inline (the API's own words) and kept polling every 8 s. These tests pin
 * the shared helper's rule and the same-origin guarantee for `next`.
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  AUTH_EXPIRED_MESSAGE,
  fetchJson,
  loginRedirectPath,
} from "../src/lib/sessionFetch.js";

function stubFetch(response) {
  globalThis.fetch = async () => response;
}

const jsonResponse = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

test("a 200 returns the parsed body", async () => {
  stubFetch(jsonResponse({ stats: { videosAnalyzed: 3 } }));
  const result = await fetchJson("/api/dashboard");
  assert.equal(result.ok, true);
  assert.equal(result.status, 200);
  assert.equal(result.unauthorized, false);
  assert.equal(result.data.stats.videosAnalyzed, 3);
});

test("a 401 is flagged and asks for the login redirect", async () => {
  stubFetch(jsonResponse({ error: "Authentication required" }, 401));
  const targets = [];
  const result = await fetchJson("/api/dashboard", { redirect: (path) => targets.push(path) });

  assert.equal(result.unauthorized, true);
  assert.equal(result.ok, false);
  assert.deepEqual(result.data, {}, "the auth text must never reach the page");
  assert.equal(targets.length, 1);
  assert.match(targets[0], /^\/login/);
});

test("a 500 keeps the body but is not treated as a sign-out", async () => {
  stubFetch(jsonResponse({ error: "Internal server error", requestId: "r1" }, 500));
  const targets = [];
  const result = await fetchJson("/api/dashboard", { redirect: (path) => targets.push(path) });

  assert.equal(result.ok, false);
  assert.equal(result.status, 500);
  assert.equal(result.unauthorized, false);
  assert.deepEqual(targets, []);
  assert.equal(result.data.requestId, "r1");
});

test("a non-JSON body does not throw", async () => {
  stubFetch(new Response("<html>Bad Gateway</html>", {
    status: 502,
    headers: { "content-type": "text/html" },
  }));
  const result = await fetchJson("/api/dashboard");
  assert.equal(result.status, 502);
  assert.deepEqual(result.data, {});
});

test("the login path is always same-origin", () => {
  assert.equal(loginRedirectPath("/analyzer"), "/login?next=%2Fanalyzer");
  assert.equal(loginRedirectPath("/competitors", "?tab=ads"), "/login?next=%2Fcompetitors%3Ftab%3Dads");
  // Anything not a plain relative path collapses to /login, so `next` can never be
  // used as an open redirect.
  assert.equal(loginRedirectPath("https://evil.test/x"), "/login");
  assert.equal(loginRedirectPath("//evil.test/x"), "/login");
  assert.equal(loginRedirectPath("/\\evil.test"), "/login");
  assert.equal(loginRedirectPath(""), "/login?next=%2F");
});

test("already being on /login does not nest another next parameter", () => {
  assert.equal(loginRedirectPath("/login"), "/login");
  assert.equal(loginRedirectPath("/login", "?next=%2Fanalyzer"), "/login");
});

test("the operator-facing sentence is ours, not the API's", () => {
  assert.doesNotMatch(AUTH_EXPIRED_MESSAGE, /authentication required/i);
  assert.match(AUTH_EXPIRED_MESSAGE, /sign in again/i);
});

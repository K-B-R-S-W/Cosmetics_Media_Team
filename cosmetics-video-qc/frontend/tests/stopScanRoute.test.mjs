import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";

const { POST } = await import("../src/app/api/competitors/stop/route.js");

/**
 * A PostgREST emulator behind a real supabase-js client. The route under test
 * is the real handler; only the HTTP boundary is faked.
 */
function installPostgrest({ row, patchedRows }) {
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url;
    const method = (init.method || "GET").toUpperCase();
    calls.push({ url, method });
    let body = null;
    if (method === "GET") {
      body = row ? [row] : [];
    } else if (method === "PATCH") {
      body = patchedRows ?? [];
    }
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  return calls;
}

function stopRequest(body) {
  return POST(new Request("http://localhost/api/competitors/stop", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }));
}

beforeEach(() => {
  globalThis.__testCurrentUser = { id: "user-1", email: "tester@example.com" };
});

test("stop returns 401 without a session", async () => {
  globalThis.__testCurrentUser = null;
  installPostgrest({ row: null });
  const response = await stopRequest({ runId: "run-1" });
  assert.equal(response.status, 401);
});

test("stop returns 400 without a runId", async () => {
  installPostgrest({ row: null });
  const response = await stopRequest({});
  assert.equal(response.status, 400);
});

test("stop returns 404 for an unknown run", async () => {
  installPostgrest({ row: null });
  const response = await stopRequest({ runId: "missing" });
  assert.equal(response.status, 404);
});

test("stop returns 409 for an inactive run", async () => {
  installPostgrest({ row: { id: "run-1", status: "success", details: {} } });
  const response = await stopRequest({ runId: "run-1" });
  assert.equal(response.status, 409);
});

test("stop marks an active run as cancel-requested", async () => {
  const calls = installPostgrest({
    row: { id: "run-1", status: "running", details: { days: 7, kept: true } },
    patchedRows: [{ id: "run-1", status: "running" }],
  });
  const response = await stopRequest({ runId: "run-1" });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.success, true);
  const patch = calls.find((call) => call.method === "PATCH");
  assert.ok(patch, "the route must issue a PATCH");
  assert.match(patch.url, /status=in\./);
});

test("stop returns 409 when a concurrent stop already won the update", async () => {
  installPostgrest({
    row: { id: "run-1", status: "queued", details: {} },
    patchedRows: [],
  });
  const response = await stopRequest({ runId: "run-1" });
  assert.equal(response.status, 409);
});

test("stop converts an unexpected failure into a JSON 500", async () => {
  globalThis.fetch = async () => {
    throw new Error("network down");
  };
  const response = await stopRequest({ runId: "run-1" });
  assert.equal(response.status, 500);
  const payload = await response.json();
  assert.equal(typeof payload.error, "string");
});

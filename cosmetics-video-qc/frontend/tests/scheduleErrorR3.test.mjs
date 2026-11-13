import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
process.env.ON_DEMAND_WAKE = "off";
process.env.CRON_SECRET = "r3-cron-secret";

const { GET: scheduleGet } = await import("../src/app/api/competitors/schedule/route.js");
const { GET: cronGet } = await import("../src/app/api/cron/competitor-scan/route.js");

const RAW = "db exploded: relation private_schedule leaked";

function failingPostgrest() {
  globalThis.fetch = async () => new Response(JSON.stringify({ message: RAW, code: "XX000" }), {
    status: 500,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  failingPostgrest();
});

function cronRequest(headers = {}) {
  return cronGet(new Request("http://localhost/api/cron/competitor-scan", { headers }));
}

test("R3-2 the schedule GET hides the Supabase error text", async () => {
  const response = await scheduleGet();
  assert.equal(response.status, 500);
  const payload = await response.json();
  assert.deepEqual(Object.keys(payload).sort(), ["error", "requestId"]);
  assert.equal(payload.error, "Internal server error");
  assert.equal(typeof payload.requestId, "string");
  assert.doesNotMatch(JSON.stringify(payload), /private_schedule|db exploded|XX000/);
});

test("R3-2 the cron route hides the Supabase error text for a valid secret", async () => {
  const response = await cronRequest({ authorization: "Bearer r3-cron-secret" });
  assert.equal(response.status, 500);
  const payload = await response.json();
  assert.deepEqual(Object.keys(payload).sort(), ["error", "requestId"]);
  assert.equal(payload.error, "Internal server error");
  assert.equal(typeof payload.requestId, "string");
  assert.doesNotMatch(JSON.stringify(payload), /private_schedule|db exploded|XX000/);
});

test("R3-2 an invalid cron secret still fails closed before any read", async () => {
  let reads = 0;
  globalThis.fetch = async () => {
    reads += 1;
    return new Response(JSON.stringify({ message: RAW }), {
      status: 500,
      headers: { "content-type": "application/json" },
    });
  };
  for (const headers of [{}, { authorization: "Bearer wrong" }, { authorization: "r3-cron-secret" }]) {
    const response = await cronRequest(headers);
    assert.equal(response.status, 401);
    assert.equal((await response.json()).error, "Unauthorized");
  }
  assert.equal(reads, 0);
});

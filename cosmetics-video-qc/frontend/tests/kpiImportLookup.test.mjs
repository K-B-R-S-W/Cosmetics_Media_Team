import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";

const { POST } = await import("../src/app/api/competitors/kpi/import/route.js");

function csvForDays(count) {
  const lines = ["date,views"];
  const start = Date.UTC(2024, 0, 1);
  for (let index = 0; index < count; index += 1) {
    const date = new Date(start + index * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    lines.push(`${date},${100 + index}`);
  }
  return lines.join("\n");
}

function formRequest(count) {
  const form = new FormData();
  form.append("file", new File([csvForDays(count)], "kpi.csv", { type: "text/csv" }));
  form.append("dateColumn", "0");
  form.append("mappings", JSON.stringify([{ column: 1, metric: "views" }]));
  form.append("platform", "instagram");
  form.append("account", "brand");
  return POST(new Request("http://localhost/api/competitors/kpi/import?mode=preview", {
    method: "POST",
    body: form,
  }));
}

test("a large period list is looked up in chunks of at most 200", async () => {
  const requests = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(typeof input === "string" ? input : input.url));
    requests.push(url);
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const response = await formRequest(450);
  assert.equal(response.status, 200);
  assert.equal(requests.length, 3, "450 periods split into 200 + 200 + 50");
  for (const url of requests) {
    assert.ok(url.toString().length < 8 * 1024, "no PostgREST URL exceeds 8 KB");
    const periodFilter = url.searchParams.get("period_start");
    assert.ok(periodFilter.startsWith("in.("), periodFilter);
    const values = periodFilter.slice(4, -1).split(",").filter(Boolean);
    assert.ok(values.length <= 200, `${values.length} ids in one query`);
  }

  const payload = await response.json();
  assert.equal(payload.parsed, 450);
});

test("a failed stored-row lookup is an error, not a preview of 450 new rows", async () => {
  globalThis.fetch = async () => new Response(JSON.stringify({ message: "lookup exploded" }), {
    status: 500,
    headers: { "content-type": "application/json" },
  });

  const response = await formRequest(450);
  assert.notEqual(response.status, 200);
  const payload = await response.json();
  assert.match(payload.error, /lookup|existing|KPI/i);
  assert.equal(payload.preview, undefined);
});

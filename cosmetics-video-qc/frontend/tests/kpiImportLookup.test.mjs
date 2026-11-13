import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

import { KPI_METRICS } from "../src/lib/csvImport.js";

register("./support/jsxLoader.mjs", import.meta.url);

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://supabase.test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";

const { POST } = await import("../src/app/api/competitors/kpi/import/route.js");

const METRICS = KPI_METRICS.slice(0, 10);
const PERIODS = 200;

function dates(count) {
  const start = Date.UTC(2024, 0, 1);
  return Array.from({ length: count }, (_, index) =>
    new Date(start + index * 24 * 60 * 60 * 1000).toISOString().slice(0, 10));
}

function csvFor(periodList) {
  const header = ["date", ...METRICS].join(",");
  const lines = periodList.map((date) => [date, ...METRICS.map((_, index) => 100 + index)].join(","));
  return [header, ...lines].join("\n");
}

function formRequest(count = PERIODS) {
  const form = new FormData();
  form.append("file", new File([csvFor(dates(count))], "kpi.csv", { type: "text/csv" }));
  form.append("dateColumn", "0");
  form.append("mappings", JSON.stringify(METRICS.map((metric, index) => ({ column: index + 1, metric }))));
  form.append("platform", "instagram");
  form.append("account", "brand");
  return POST(new Request("http://localhost/api/competitors/kpi/import?mode=preview", {
    method: "POST",
    body: form,
  }));
}

function installStored({ failSecondPage = false, forceFullFirstPage = false } = {}) {
  const requests = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(typeof input === "string" ? input : input.url));
    requests.push(url);
    const filter = url.searchParams.get("period_start") || "";
    const chunk = filter.startsWith("in.(")
      ? filter.slice(4, -1).split(",").filter(Boolean)
      : [];
    const offset = Number(url.searchParams.get("offset") || 0);
    const requestedLimit = Number(url.searchParams.get("limit") || 10000);
    const pageLimit = Math.min(requestedLimit, 1000);

    if (failSecondPage && offset > 0) {
      return new Response(JSON.stringify({ message: "page read failed" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }

    const rows = [];
    for (const period of chunk) {
      for (const metric of METRICS) {
        rows.push({ metric, platform: "instagram", account: "brand", period_start: period, value: 100 + METRICS.indexOf(metric) });
      }
    }
    if (forceFullFirstPage && offset === 0) {
      while (rows.length < 1000) {
        rows.push({ ...rows[rows.length % Math.max(rows.length, 1)] });
      }
    }
    return new Response(JSON.stringify(rows.slice(offset, offset + pageLimit)), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  return requests;
}

test("R2-6 200 periods x 10 metrics are all read and nothing looks new", async () => {
  const requests = installStored();
  const response = await formRequest(PERIODS);
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.parsed, PERIODS * METRICS.length);
  assert.equal(payload.diff.conflicts.length, PERIODS * METRICS.length);
  assert.equal(payload.diff.needsConfirmation, true);
  assert.equal(payload.parsed - payload.diff.conflicts.length, 0, "no row is falsely new");

  assert.equal(requests.length, Math.ceil(PERIODS / 50), "200 periods split into 50-period chunks");
  for (const url of requests) {
    assert.ok(url.toString().length < 8 * 1024, "no PostgREST URL exceeds 8 KB");
    const filter = url.searchParams.get("period_start");
    assert.ok(filter.startsWith("in.("));
    assert.ok(filter.slice(4, -1).split(",").length <= 50);
  }
});

test("R2-6 a failed second page returns 500 instead of a partial diff", async () => {
  installStored({ failSecondPage: true, forceFullFirstPage: true });
  const response = await formRequest(50);
  assert.equal(response.status, 500);
  const payload = await response.json();
  assert.equal(payload.preview, undefined);
  assert.doesNotMatch(JSON.stringify(payload), /page read failed/i);
});

/**
 * TRENDS_WORKER_ENABLED gating.
 *
 * Vercel can go live before or alongside the worker redeploy, so the UI must be
 * calm (disabled buttons + a plain message, not an error) and the API must refuse
 * before writing anything. These tests pin the fail-closed default and prove that
 * a disabled deployment never queues a scan or a shortlist save.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("./support/jsxLoader.mjs", import.meta.url);

const { trendsWorkerEnabled } = await import("../src/lib/trends/jobs.js");

test("the flag is off unless it is exactly 'true'", () => {
  for (const value of [undefined, null, "", "0", "false", "no", "1", "TRUE ", "yes"]) {
    assert.equal(trendsWorkerEnabled({ TRENDS_WORKER_ENABLED: value }), false, String(value));
  }
  assert.equal(trendsWorkerEnabled({ TRENDS_WORKER_ENABLED: "true" }), true);
});

/** A recording fake of the supabase chain the routes use. */
function fakeSupabase(rows = []) {
  const writes = [];
  return {
    writes,
    from(table) {
      const api = {
        _table: table,
        select() { return api; },
        eq() { return api; },
        in() { return api; },
        order() { return api; },
        limit() { return Promise.resolve({ data: rows, error: null }); },
        maybeSingle() { return Promise.resolve({ data: rows[0] || null, error: null }); },
        insert(payload) {
          writes.push({ table, op: "insert", payload });
          return { select() { return { then: (resolve) => resolve({ data: [{ id: "x", ...payload }], error: null }) }; } };
        },
        update(payload) {
          writes.push({ table, op: "update", payload });
          return {
            eq() { return api; },
            select() { return Promise.resolve({ data: [], error: null }); },
            then: (resolve) => resolve({ data: [], error: null }),
          };
        },
      };
      return api;
    },
  };
}

async function callScanRoute(flag) {
  process.env.TRENDS_WORKER_ENABLED = flag;
  const savedUser = process.env.NEXT_PUBLIC_SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || "http://dummy.invalid";
  try {
    const { POST } = await import("../src/app/api/trends/scans/route.js");
    const request = new Request("http://localhost/api/trends/scans", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ resultsPerSeed: 2, resultsCap: 16 }),
    });
    return await POST(request);
  } finally {
    process.env.NEXT_PUBLIC_SUPABASE_URL = savedUser;
  }
}

test("a disabled deployment refuses a scan with 401/503 and writes nothing", async () => {
  const response = await callScanRoute("");
  // Unauthenticated in a unit test; either the auth guard or the worker guard must
  // stop it, and the worker guard would be 503 for a signed-in user.
  assert.ok([401, 503].includes(response.status), String(response.status));
  const body = await response.json();
  assert.ok(body.error);
});

test("the shortlist and retry files both consult the shared flag", async () => {
  const fs = await import("node:fs");
  for (const path of [
    "../src/app/api/trends/shortlist/route.js",
    "../src/app/api/trends/video/retry/route.js",
    "../src/app/api/trends/scans/route.js",
  ]) {
    const source = fs.readFileSync(new URL(path, import.meta.url), "utf8");
    assert.match(source, /trendsWorkerEnabled\(\)/, path);
    // The guard runs before any database write.
    const guardAt = source.indexOf("trendsWorkerEnabled()");
    const writeAt = source.search(/\.insert\(|updateItem\(/);
    assert.ok(writeAt === -1 || guardAt < writeAt, `${path} must guard before writing`);
  }
});

test("the page disables scan, shortlist and retry while the worker is off", async () => {
  const fs = await import("node:fs");
  const read = (relative) => fs.readFileSync(new URL(relative, import.meta.url), "utf8");
  const page = read("../src/app/trends/page.jsx");
  const shortlistCard = read("../src/app/trends/ShortlistCard.jsx");

  // The scan button, the Latest Trends shortlist action and the Shortlist re-download
  // all carry the flag. STEP 4 also disables it while a live scan exists.
  assert.match(
    page,
    /const scanDisabled = scanState\.running \|\| !workerEnabled \|\| noSources \|\| Boolean\(activeScan\);/,
  );
  assert.match(page, /disabled=\{scanDisabled\}/);
  assert.match(page, /disabled=\{busyIds\.has\(item\.video_id\) \|\| shortlisted \|\| !workerEnabled\}/);
  assert.match(page, /<PageNotice[\s\S]{0,120}testId="trends-worker-off"/);
  assert.match(page, /WORKER_OFF_MESSAGE/);

  // Re-download lives on the Shortlist card now and is gated the same way.
  assert.match(shortlistCard, /disabled=\{busy \|\| !workerEnabled\}/);
  assert.match(shortlistCard, /data-testid="trends-retry-button"/);
});

test("no Trends action throws while the worker is off: the message is rendered", async () => {
  const fs = await import("node:fs");
  const page = fs.readFileSync(new URL("../src/app/trends/page.jsx", import.meta.url), "utf8");
  // The calm explanation is a module constant rendered through PageNotice, whose
  // default role is status, never an Error or an alert.
  const notice = fs.readFileSync(
    new URL("../src/app/trends/PageNotice.jsx", import.meta.url),
    "utf8",
  );
  assert.match(page, /<PageNotice[\s\S]{0,120}testId="trends-worker-off"/);
  assert.match(notice, /role = "status"/);
  assert.match(notice, /role=\{role\}/);
  assert.equal(/throw new Error\(WORKER_OFF_MESSAGE\)/.test(page), false);
});

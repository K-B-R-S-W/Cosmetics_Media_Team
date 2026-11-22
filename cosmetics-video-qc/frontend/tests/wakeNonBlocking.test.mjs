import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { onDemandWakeProvider } from "../src/lib/onDemandWorker.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));

function read(...parts) {
  return fs.readFileSync(path.join(HERE, "..", "src", ...parts), "utf8");
}

// RUN 2 / W3. The submit routes must not await the worker wake, and must never
// suppress the Fly start because the worker heartbeat looks fresh.

test("analyze wakes after the response via after(), not inside the request path", () => {
  const source = read("app", "api", "analyze", "route.js");
  assert.match(source, /import \{[^}]*\bafter\b[^}]*\} from "next\/server"/);
  assert.match(source, /after\(async \(\) => \{/);
  const afterAt = source.indexOf("after(async () => {");
  const responseAt = source.indexOf("return NextResponse.json({", afterAt);
  assert.ok(afterAt > 0, "the analyze route must schedule the wake with after()");
  assert.ok(
    responseAt > afterAt,
    "the response must be returned after the wake is scheduled, not awaited",
  );
  assert.doesNotMatch(
    source,
    /await wakeWorkerSafely\(\{[\s\S]{0,200}?\}\);\s*\n\s*return NextResponse\.json/,
    "the analyze route must not await the wake before responding",
  );
});

test("analyze no longer reads the worker heartbeat before the wake", () => {
  const source = read("app", "api", "analyze", "route.js");
  assert.doesNotMatch(source, /hasFreshWorkerHeartbeat/);
  assert.doesNotMatch(source, /heartbeatFresh/);
});

test("the wake failure is persisted on the queue rows", () => {
  const analyze = read("app", "api", "analyze", "route.js");
  assert.match(analyze, /wake_error: message/);
  assert.match(analyze, /from\("analysis_jobs"\)/);

  const competitors = read("app", "api", "competitors", "route.js");
  assert.match(competitors, /wake_error: message/);
  assert.match(competitors, /from\("scraper_runs"\)/);

  const ads = read("app", "api", "competitors", "ads", "route.js");
  assert.match(ads, /wake_error: message/);
});

test("no route gates the wake on a fresh heartbeat any more", () => {
  const routes = [
    read("app", "api", "analyze", "route.js"),
    read("app", "api", "competitors", "route.js"),
    read("app", "api", "competitors", "ads", "route.js"),
    read("app", "api", "competitors", "check", "route.js"),
    read("app", "api", "competitors", "profiles", "route.js"),
    read("app", "api", "cron", "competitor-scan", "route.js"),
  ];
  for (const source of routes) {
    assert.doesNotMatch(source, /heartbeatFresh:\s*(?:await\s+)?hasFreshWorkerHeartbeat/);
  }
});

test("ON_DEMAND_WAKE=fly is the production provider", () => {
  assert.equal(onDemandWakeProvider({ ON_DEMAND_WAKE: "fly" }), "fly");
});

test("the wake env names the code reads are the documented three", () => {
  const source = read("lib", "wakeWorker.js");
  for (const name of ["FLY_API_TOKEN", "FLY_APP_NAME", "FLY_WORKER_MACHINE_ID"]) {
    assert.match(source, new RegExp(name));
  }
  // A wake must never be able to run without all three.
  assert.match(source, /if \(missing\.length\) \{[\s\S]{0,200}?throw flyError/);
});

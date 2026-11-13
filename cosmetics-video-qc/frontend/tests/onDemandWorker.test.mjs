import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  STARTING_NOTE_DELAY_MS,
  STARTING_NOTE_TEXT,
  onDemandWakeProvider,
  onDemandWorkerActive,
  onDemandWorkerEnabled,
  shouldShowStartingNote,
} from "../src/lib/onDemandWorker.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));

const SINCE = "2026-11-12T03:00:00.000Z";
const START = new Date(SINCE).getTime();

test("the flag is on only for the exact on value", () => {
  assert.equal(onDemandWorkerEnabled("on"), true);
  assert.equal(onDemandWorkerEnabled(" ON "), true);
  assert.equal(onDemandWorkerEnabled("off"), false);
  assert.equal(onDemandWorkerEnabled(undefined), false);
  assert.equal(onDemandWorkerEnabled(""), false);
});

test("the note waits for the full 10 seconds", () => {
  assert.equal(STARTING_NOTE_DELAY_MS, 10_000);
  assert.equal(
    shouldShowStartingNote({ enabled: true, queued: true, since: SINCE, now: START + 9_000 }),
    false,
  );
  assert.equal(
    shouldShowStartingNote({ enabled: true, queued: true, since: SINCE, now: START + 10_001 }),
    true,
  );
});

test("the note never shows when the flag is off or the job moved on", () => {
  assert.equal(
    shouldShowStartingNote({ enabled: false, queued: true, since: SINCE, now: START + 20_000 }),
    false,
  );
  assert.equal(
    shouldShowStartingNote({ enabled: true, queued: false, since: SINCE, now: START + 20_000 }),
    false,
  );
  assert.equal(
    shouldShowStartingNote({ enabled: true, queued: true, since: null, now: START + 20_000 }),
    false,
  );
});

test("the note text is the exact neutral wording", () => {
  assert.equal(STARTING_NOTE_TEXT, "Starting the analyzer… this can take up to a minute.");
});

test("ON_DEMAND_WAKE decides on for local or fly, off otherwise", () => {
  assert.equal(onDemandWakeProvider({ ON_DEMAND_WAKE: "off" }), "off");
  assert.equal(onDemandWakeProvider({ ON_DEMAND_WAKE: "local" }), "local");
  assert.equal(onDemandWakeProvider({ ON_DEMAND_WAKE: " FLY " }), "fly");
  assert.equal(onDemandWakeProvider({ ON_DEMAND_WAKE: "bogus" }), "off");
  assert.equal(onDemandWorkerActive({ ON_DEMAND_WAKE: "local" }), true);
  assert.equal(onDemandWorkerActive({ ON_DEMAND_WAKE: "fly" }), true);
  assert.equal(onDemandWorkerActive({ ON_DEMAND_WAKE: "off" }), false);
});

test("the old NEXT_PUBLIC flag still works when ON_DEMAND_WAKE is unset", () => {
  assert.equal(onDemandWakeProvider({ NEXT_PUBLIC_ON_DEMAND_WORKER: "on" }), "local");
  assert.equal(onDemandWorkerActive({ NEXT_PUBLIC_ON_DEMAND_WORKER: "on" }), true);
  assert.equal(onDemandWakeProvider({ NEXT_PUBLIC_ON_DEMAND_WORKER: "off" }), "off");
  // An explicit new switch wins over the old flag.
  assert.equal(
    onDemandWakeProvider({ ON_DEMAND_WAKE: "off", NEXT_PUBLIC_ON_DEMAND_WORKER: "on" }),
    "off",
  );
});

test("health, status and competitors use the server-side switch", () => {
  const read = (...parts) => fs.readFileSync(path.join(HERE, "..", "src", "app", "api", ...parts), "utf8");
  const files = [
    fs.readFileSync(path.join(HERE, "..", "src", "lib", "healthService.js"), "utf8"),
    read("analyze", "[jobId]", "status", "route.js"),
    read("competitors", "route.js"),
  ];
  for (const source of files) {
    assert.match(source, /onDemandWorkerActive\(process\.env\)/);
    assert.doesNotMatch(source, /onDemandWorkerEnabled\(process\.env\.NEXT_PUBLIC_ON_DEMAND_WORKER\)/);
  }
});

test("a fresh heartbeat makes the stale-queue helper skip the wake", async () => {
  const { wakeIfStaleQueue } = await import("../src/lib/staleQueueWake.js");
  let calls = 0;
  const result = await wakeIfStaleQueue({
    enabled: true,
    status: "queued",
    queuedAt: new Date(Date.now() - 60_000).toISOString(),
    source: "analyze-stale",
    id: "job-1",
    isHeartbeatFresh: async () => true,
    wake: async () => {
      calls += 1;
      return { started: true };
    },
  });
  assert.equal(result.woken, false);
  assert.equal(result.reason, "heartbeat_fresh");
  assert.equal(calls, 0);
});

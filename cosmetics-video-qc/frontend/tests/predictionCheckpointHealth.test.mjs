import test from "node:test";
import assert from "node:assert/strict";
import {
  buildHealthResponse,
  evaluateCheckpointSchedulerHealth,
  CHECKPOINT_TICK_STALE_MS,
} from "../src/lib/healthContract.js";

const NOW = Date.parse("2026-12-08T12:00:00.000Z");

function freshHeartbeat(extraValue = {}) {
  return {
    updated_at: new Date(NOW - 5_000).toISOString(),
    value: {
      timestamp: Math.floor((NOW - 5_000) / 1000),
      last_poll_at: Math.floor((NOW - 5_000) / 1000),
      system_status: "SYSTEM ONLINE",
      status: "200 OK",
      worker_kind: "fly",
      ...extraValue,
    },
  };
}

test("active_work.kind === 'prediction_checkpoint' is accepted and marks worker busy", () => {
  const res = buildHealthResponse({
    databaseOk: true,
    heartbeatRow: freshHeartbeat({
      last_poll_at: Math.floor((NOW - 200_000) / 1000),
      active_work: {
        kind: "prediction_checkpoint",
        started_at: Math.floor((NOW - 200_000) / 1000),
      },
    }),
    pauseValue: false,
    now: NOW,
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.busy, true);
  assert.equal(res.body.status, "ok");
});

test("when checkpoint scheduler is not installed, health response omits checkpointScheduler key", () => {
  const res = buildHealthResponse({
    databaseOk: true,
    heartbeatRow: freshHeartbeat(),
    pauseValue: false,
    now: NOW,
  });
  assert.equal(Object.prototype.hasOwnProperty.call(res.body, "checkpointScheduler"), false);
});

test("checkpoint scheduler distinguishes grace window, no_recent_tick, tick_not_delivered, worker_wake_failed, and ok", () => {
  const noRecent = evaluateCheckpointSchedulerHealth(
    {
      installed: true,
      lastTickAt: new Date(NOW - CHECKPOINT_TICK_STALE_MS - 60_000).toISOString(),
    },
    NOW
  );
  assert.equal(noRecent.status, "degraded");
  assert.equal(noRecent.reason, "no_recent_tick");

  const withinGrace = evaluateCheckpointSchedulerHealth(
    {
      installed: true,
      lastCronRunAt: new Date(NOW - 60_000).toISOString(),
      lastTickAt: new Date(NOW - 15 * 60_000).toISOString(),
    },
    NOW
  );
  assert.equal(withinGrace.status, "ok");
  assert.equal(withinGrace.reason, "ok");

  const notDeliveredOlderTick = evaluateCheckpointSchedulerHealth(
    {
      installed: true,
      lastCronRunAt: new Date(NOW - 3 * 60_000).toISOString(),
      lastTickAt: new Date(NOW - 15 * 60_000).toISOString(),
    },
    NOW
  );
  assert.equal(notDeliveredOlderTick.status, "degraded");
  assert.equal(notDeliveredOlderTick.reason, "tick_not_delivered");

  const notDeliveredMissingTick = evaluateCheckpointSchedulerHealth(
    {
      installed: true,
      lastCronRunAt: new Date(NOW - 3 * 60_000).toISOString(),
      lastTickAt: null,
    },
    NOW
  );
  assert.equal(notDeliveredMissingTick.status, "degraded");
  assert.equal(notDeliveredMissingTick.reason, "tick_not_delivered");

  const wakeFailed = evaluateCheckpointSchedulerHealth(
    {
      installed: true,
      lastTickAt: new Date(NOW - 60_000).toISOString(),
      lastWakeAttempted: true,
      lastWakeOk: false,
      lastWakeReason: "fly_500",
    },
    NOW
  );
  assert.equal(wakeFailed.status, "degraded");
  assert.equal(wakeFailed.reason, "worker_wake_failed");

  const healthy = evaluateCheckpointSchedulerHealth(
    {
      installed: true,
      lastTickAt: new Date(NOW - 60_000).toISOString(),
      lastWakeAttempted: true,
      lastWakeOk: true,
    },
    NOW
  );
  assert.equal(healthy.status, "ok");
  assert.equal(healthy.reason, "ok");
});

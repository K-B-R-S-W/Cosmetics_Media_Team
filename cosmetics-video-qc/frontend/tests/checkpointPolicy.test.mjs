import test from "node:test";
import assert from "node:assert/strict";

import sharedPolicy from "../../shared/prediction_checkpoint_policy.json" with { type: "json" };
import {
  CATCH_UP_MAX_ATTEMPTS,
  CHECKPOINT_NAMES,
  MAX_ATTEMPTS,
  RETRY_DELAYS_SECONDS,
  SUPPORTED_PLATFORMS,
  UNSUPPORTED_PLATFORMS,
  buildCheckpointJobSpecs,
  canonicalCheckpointPlatform,
  isSupportedPlatform,
  retryDelaySeconds,
} from "../src/lib/checkpointPolicy.js";

test("frontend checkpointPolicy matches shared prediction_checkpoint_policy.json", () => {
  assert.deepEqual(CHECKPOINT_NAMES, sharedPolicy.checkpoints.map((c) => c.name));
  assert.equal(MAX_ATTEMPTS, sharedPolicy.max_attempts);
  assert.deepEqual(RETRY_DELAYS_SECONDS, sharedPolicy.retry_delays_seconds);
  assert.equal(CATCH_UP_MAX_ATTEMPTS, sharedPolicy.catch_up_max_attempts);
  assert.deepEqual([...SUPPORTED_PLATFORMS].sort(), [...sharedPolicy.supported_platforms].sort());
  assert.deepEqual([...UNSUPPORTED_PLATFORMS].sort(), [...sharedPolicy.unsupported_platforms].sort());
});

test("platform canonicalization and support rules do not silently default unknowns", () => {
  assert.equal(canonicalCheckpointPlatform("instagram_reels"), "instagram");
  assert.equal(canonicalCheckpointPlatform("tiktok"), "tiktok");
  assert.equal(canonicalCheckpointPlatform("facebook_reels"), "facebook");
  assert.equal(canonicalCheckpointPlatform("youtube_shorts"), "youtube");
  assert.equal(canonicalCheckpointPlatform("snapchat"), null);
  assert.equal(isSupportedPlatform("tiktok"), true);
  assert.equal(isSupportedPlatform("instagram"), true);
  assert.equal(isSupportedPlatform("facebook"), true);
  assert.equal(isSupportedPlatform("youtube"), true);
  assert.equal(isSupportedPlatform("snapchat"), false);
  assert.equal(isSupportedPlatform("unknown"), false);
});

test("buildCheckpointJobSpecs computes exact due, grace, and late boundaries", () => {
  const specs = buildCheckpointJobSpecs("2026-12-01T00:00:00Z", "tiktok");
  assert.deepEqual(specs, [
    {
      checkpoint: "24h",
      due_at: "2026-12-02T00:00:00.000Z",
      grace_ends_at: "2026-12-02T06:00:00.000Z",
      late_ends_at: "2026-12-04T00:00:00.000Z",
      status: "pending",
    },
    {
      checkpoint: "72h",
      due_at: "2026-12-04T00:00:00.000Z",
      grace_ends_at: "2026-12-04T12:00:00.000Z",
      late_ends_at: "2026-12-08T00:00:00.000Z",
      status: "pending",
    },
    {
      checkpoint: "7d",
      due_at: "2026-12-08T00:00:00.000Z",
      grace_ends_at: "2026-12-09T00:00:00.000Z",
      late_ends_at: "2026-12-31T00:00:00.000Z",
      status: "pending",
    },
    {
      checkpoint: "30d",
      due_at: "2026-12-31T00:00:00.000Z",
      grace_ends_at: "2027-01-03T00:00:00.000Z",
      late_ends_at: "2027-01-07T00:00:00.000Z",
      status: "pending",
    },
  ]);

  for (const platform of ["facebook", "youtube"]) {
    const specs = buildCheckpointJobSpecs("2026-12-01T00:00:00Z", platform);
    assert.ok(specs.every((row) => row.status === "pending"), platform);
  }
  const other = buildCheckpointJobSpecs("2026-12-01T00:00:00Z", "snapchat");
  assert.ok(other.every((row) => row.status === "unsupported"));
  assert.equal(retryDelaySeconds(1), 900);
  assert.equal(retryDelaySeconds(4), 21600);
  assert.equal(retryDelaySeconds(5), null);
});

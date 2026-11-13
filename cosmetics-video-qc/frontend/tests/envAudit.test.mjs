import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  KEY_GROUPS,
  LEGACY_KEY_NAMES,
  migrateLegacyKeyNames,
} from "../src/lib/settingsKeyPolicy.js";
import {
  ADMIN_HEADER,
  MIN_ADMIN_KEY_LENGTH,
  authorizeAdminRequest,
  resolveAdminOverrideKey,
} from "../src/lib/adminAuth.js";
import { onDemandWakeWarning } from "../src/lib/onDemandWorker.js";

test("C5 the Facebook Apify slots use the names the backend reads", () => {
  assert.ok(KEY_GROUPS.apify.includes("APIFY_API_TOKEN_FACEBOOK_PAGES_1"));
  assert.ok(KEY_GROUPS.apify.includes("APIFY_API_TOKEN_FACEBOOK_PAGES_2"));
  assert.equal(KEY_GROUPS.apify.includes("APIFY_API_TOKEN_FACEBOOK_1"), false);
  assert.equal(KEY_GROUPS.apify.includes("APIFY_API_TOKEN_FACEBOOK_2"), false);

  const example = fs.readFileSync(new URL("../.env.example", import.meta.url), "utf8");
  assert.match(example, /^APIFY_API_TOKEN_FACEBOOK_PAGES_1=/m);
  assert.match(example, /^APIFY_API_TOKEN_FACEBOOK_PAGES_2=/m);
  assert.doesNotMatch(example, /^APIFY_API_TOKEN_FACEBOOK_[12]=/m);
});

test("C5 a saved legacy Facebook key migrates to the current name", () => {
  assert.deepEqual(LEGACY_KEY_NAMES, {
    APIFY_API_TOKEN_FACEBOOK_1: "APIFY_API_TOKEN_FACEBOOK_PAGES_1",
    APIFY_API_TOKEN_FACEBOOK_2: "APIFY_API_TOKEN_FACEBOOK_PAGES_2",
  });
  const migrated = migrateLegacyKeyNames({
    APIFY_API_TOKEN_FACEBOOK_1: "old-1",
    APIFY_API_TOKEN_FACEBOOK_2: "old-2",
  });
  assert.equal(migrated.APIFY_API_TOKEN_FACEBOOK_PAGES_1, "old-1");
  assert.equal(migrated.APIFY_API_TOKEN_FACEBOOK_PAGES_2, "old-2");
  // A current value always wins over the legacy one.
  const current = migrateLegacyKeyNames({
    APIFY_API_TOKEN_FACEBOOK_1: "old",
    APIFY_API_TOKEN_FACEBOOK_PAGES_1: "new",
  });
  assert.equal(current.APIFY_API_TOKEN_FACEBOOK_PAGES_1, "new");
});

test("C5 Fly wake warns about missing or placeholder server vars", () => {
  const complete = {
    ON_DEMAND_WAKE: "fly",
    FLY_API_TOKEN: "token-value",
    FLY_APP_NAME: "media-worker",
    FLY_WORKER_MACHINE_ID: "machine-1",
  };
  assert.equal(onDemandWakeWarning(complete), null);
  assert.equal(onDemandWakeWarning({ ...complete, ON_DEMAND_WAKE: "local" }), null);

  assert.match(onDemandWakeWarning({ ON_DEMAND_WAKE: "fly", FLY_API_TOKEN: "" }), /FLY_API_TOKEN/);
  assert.match(
    onDemandWakeWarning({ ...complete, FLY_WORKER_MACHINE_ID: "<machine-id>" }),
    /FLY_WORKER_MACHINE_ID/,
  );
});

test("C5 a short ADMIN_OVERRIDE_KEY fails closed and warns once", () => {
  assert.equal(MIN_ADMIN_KEY_LENGTH, 12);
  const previous = process.env.ADMIN_OVERRIDE_KEY;
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(" "));
  try {
    process.env.ADMIN_OVERRIDE_KEY = "only-eleven";
    assert.equal(resolveAdminOverrideKey({}), "");
    assert.equal(resolveAdminOverrideKey({}), "");
    assert.equal(warnings.filter((line) => /ADMIN_OVERRIDE_KEY/.test(line)).length, 1);

    process.env.ADMIN_OVERRIDE_KEY = "a".repeat(12);
    assert.equal(resolveAdminOverrideKey({}), "a".repeat(12));
  } finally {
    console.warn = originalWarn;
    if (previous === undefined) delete process.env.ADMIN_OVERRIDE_KEY;
    else process.env.ADMIN_OVERRIDE_KEY = previous;
  }
});

test("R4-1 an 11-character admin key is rejected with 503", async () => {
  const previous = process.env.ADMIN_OVERRIDE_KEY;
  process.env.ADMIN_OVERRIDE_KEY = "k".repeat(11);
  try {
    const request = new Request("http://localhost/api/settings/keys", {
      headers: { [ADMIN_HEADER]: "k".repeat(11) },
    });
    const result = await authorizeAdminRequest(request);
    assert.equal(result.ok, false);
    assert.equal(result.status, 503);
    assert.equal(result.error, "Admin authorization unavailable");
  } finally {
    if (previous === undefined) delete process.env.ADMIN_OVERRIDE_KEY;
    else process.env.ADMIN_OVERRIDE_KEY = previous;
  }
});

test("R4-1 a 12-character admin key is accepted", async () => {
  const previous = process.env.ADMIN_OVERRIDE_KEY;
  process.env.ADMIN_OVERRIDE_KEY = "k".repeat(12);
  try {
    const request = new Request("http://localhost/api/settings/keys", {
      headers: { [ADMIN_HEADER]: "k".repeat(12) },
    });
    const result = await authorizeAdminRequest(request);
    assert.equal(result.ok, true);
    assert.equal(result.status, 200);
  } finally {
    if (previous === undefined) delete process.env.ADMIN_OVERRIDE_KEY;
    else process.env.ADMIN_OVERRIDE_KEY = previous;
  }
});

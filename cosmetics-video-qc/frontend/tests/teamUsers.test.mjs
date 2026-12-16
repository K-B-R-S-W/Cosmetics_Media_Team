import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { describeUser, invitePerson, updatePerson, writeSwitch, BLOCK_DURATION } from "../src/lib/team/users.js";

const OWNERS = "boss@example.com";
const ID = "11111111-1111-4111-8111-111111111111";

function client(user, { inviteError = null } = {}) {
  const calls = [];
  return {
    calls,
    auth: {
      admin: {
        getUserById: async () => ({ data: { user }, error: user ? null : { message: "missing" } }),
        inviteUserByEmail: async (email) => {
          calls.push(["invite", email]);
          return inviteError ? { data: null, error: inviteError } : { data: { user: { id: ID } }, error: null };
        },
        updateUserById: async (id, attributes) => {
          calls.push(["update", id, attributes]);
          return { error: null };
        },
      },
    },
  };
}

test("statuses: active, invited, blocked, owner", () => {
  assert.equal(describeUser({ email_confirmed_at: "x" }, OWNERS).status, "active");
  assert.equal(describeUser({}, OWNERS).status, "invited");
  assert.equal(describeUser({ banned_until: "2999-01-01" }, OWNERS).status, "blocked");
  assert.equal(describeUser({ email: "Boss@example.com", email_confirmed_at: "x" }, OWNERS).owner, true);
});

test("inviting sends the email, then stores the department in app_metadata", async () => {
  const db = client(null);
  await invitePerson(db, { email: " New@Example.com ", department: "purchasing" });
  assert.deepEqual(db.calls, [
    ["invite", "new@example.com"],
    ["update", ID, { app_metadata: { department: "purchasing" } }],
  ]);
});

test("nothing is sent for a bad email or an unknown department", async () => {
  for (const body of [{ email: "nope", department: "it" }, { email: "a@b.lk", department: "admin" }, {}]) {
    const db = client(null);
    await assert.rejects(invitePerson(db, body), { status: 400 });
    assert.deepEqual(db.calls, []);
  }
});

test("an existing account is reported as a 409", async () => {
  const db = client(null, { inviteError: { code: "email_exists" } });
  await assert.rejects(invitePerson(db, { email: "a@b.lk", department: "it" }), { status: 409 });
});

test("department, block and unblock map to the right admin calls", async () => {
  const user = { id: ID, email: "staff@example.com", email_confirmed_at: "x" };
  const cases = [
    [{ action: "department", department: "marketing" }, { app_metadata: { department: "marketing" } }],
    [{ action: "department", department: null }, { app_metadata: { department: null } }],
    [{ action: "block" }, { ban_duration: BLOCK_DURATION }],
    [{ action: "unblock" }, { ban_duration: "none" }],
  ];
  for (const [body, attributes] of cases) {
    const db = client(user);
    await updatePerson(db, ID, body, OWNERS);
    assert.deepEqual(db.calls, [["update", ID, attributes]]);
  }
});

test("the owner account cannot be blocked or changed", async () => {
  const db = client({ id: ID, email: "boss@example.com", email_confirmed_at: "x" });
  await assert.rejects(updatePerson(db, ID, { action: "block" }, OWNERS), { status: 400 });
  assert.deepEqual(db.calls, []);
});

test("resend only works for someone who has not accepted yet", async () => {
  const invited = client({ id: ID, email: "new@example.com" });
  await updatePerson(invited, ID, { action: "resend" }, OWNERS);
  assert.deepEqual(invited.calls, [["invite", "new@example.com"]]);
  const active = client({ id: ID, email: "staff@example.com", email_confirmed_at: "x" });
  await assert.rejects(updatePerson(active, ID, { action: "resend" }, OWNERS), { status: 400 });
});

test("the switch only accepts a real boolean", async () => {
  await assert.rejects(writeSwitch({}, "yes"), { status: 400 });
});

test("every /api/team handler checks for the owner before doing anything", () => {
  const root = new URL("../src/app/api/team/", import.meta.url);
  let handlers = 0;
  for (const entry of fs.readdirSync(root, { recursive: true })) {
    if (!String(entry).endsWith("route.js")) continue;
    const source = fs.readFileSync(new URL(String(entry).replaceAll("\\", "/"), root), "utf8");
    for (const body of source.split(/export async function (?:GET|POST|PUT|PATCH|DELETE)\b/).slice(1)) {
      handlers += 1;
      assert.match(body, /^\([^\n]*\{\r?\n\s*const refused = refuseUnlessOwner\(request\);\r?\n\s*if \(refused\) return refused;/, String(entry));
    }
  }
  assert.ok(handlers >= 4);
});

import test from "node:test";
import assert from "node:assert/strict";
import { checkCompany } from "../src/lib/companyGuard.js";

const db = (rows, error = null) => ({
  from: () => ({ select: () => ({ eq: () => ({ limit: async () => ({ data: rows, error }) }) }) }),
});

test("off when COMPANY_KEY is not set", async () => {
  assert.deepEqual(await checkCompany(db([]), {}), { ok: true, status: "disabled" });
});
test("matching key passes; a different company is refused", async () => {
  const env = { COMPANY_KEY: "Supplement-Vault" };
  assert.equal((await checkCompany(db([{ value: { key: "supplement-vault" } }]), env)).status, "ok");
  const bad = await checkCompany(db([{ value: { key: "cosmetics" } }]), env);
  assert.equal(bad.ok, false);
  assert.equal(bad.status, "mismatch");
});
test("an unreadable or unlabelled database never blocks; a malformed key does", async () => {
  const env = { COMPANY_KEY: "cosmetics" };
  assert.equal((await checkCompany(db([]), env)).status, "unlabelled");
  assert.equal((await checkCompany(db(null, { message: "boom" }), env)).ok, true);
  const throwing = { from: () => { throw new Error("down"); } };
  assert.equal((await checkCompany(throwing, env)).status, "unchecked");
  assert.equal((await checkCompany(db([]), { COMPANY_KEY: "Bad Key!" })).ok, false);
});

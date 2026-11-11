import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures/adsContract.json");
const rows = JSON.parse(fs.readFileSync(file, "utf8")).rows;

test("P29 every saved Google ad keeps a transparency URL", () => {
  assert.ok(rows.length > 0);
  for (const row of rows) {
    assert.ok(row.adDetailUrl || row.rawAdUrl, `${row.competitor} has no transparency URL`);
  }
});

test("P29 the fixture only contains Google rows", () => {
  assert.ok(rows.every((row) => row.platform === "google"));
});

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROUTE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/app/api/competitors/ads/route.js");
const source = fs.readFileSync(ROUTE, "utf8");

test("P28 the ads list never selects every column", () => {
  // The list select is LIST_COLUMNS, plus the migration-065 column once the database has it.
  assert.match(source, /\.select\(columns\)/);
  assert.match(source, /async function listColumns\(/);
  assert.match(source, /\$\{LIST_COLUMNS\},\$\{RETURNED_COLUMN\}/);
  assert.doesNotMatch(source, /competitor_ads"\)\.select\("\*"\)/);
});

test("P28 the large payload columns are absent from LIST_COLUMNS", () => {
  const match = source.match(/const LIST_COLUMNS = \[([\s\S]*?)\]\.join\(","\);/);
  assert.ok(match, "LIST_COLUMNS must exist");
  const columns = match[1];
  assert.equal(columns.includes('"raw_json"'), false, "the whole raw_json column stays out");
  assert.equal(columns.includes('"creative_urls"'), true, "creative_urls is needed by the tiles");
  for (const alias of ["raw_ad_url", "raw_advertiser_name", "raw_is_verified", "raw_days_shown"]) {
    assert.equal(columns.includes(alias), true, `${alias} raw key is needed`);
  }
  for (const required of ["id", "competitor_name", "platform", "metrics", "image_urls", "advertiser_name"]) {
    assert.equal(columns.includes(`"${required}"`), true, `${required} is needed by the tiles`);
  }
});

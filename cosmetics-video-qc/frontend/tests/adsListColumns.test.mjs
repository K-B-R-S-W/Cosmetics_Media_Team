import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROUTE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/app/api/competitors/ads/route.js");
const source = fs.readFileSync(ROUTE, "utf8");

test("P28 the ads list never selects every column", () => {
  assert.match(source, /\.select\(LIST_COLUMNS\)/);
  assert.doesNotMatch(source, /competitor_ads"\)\.select\("\*"\)/);
});

test("P28 the large payload columns are absent from LIST_COLUMNS", () => {
  const match = source.match(/const LIST_COLUMNS = \[([\s\S]*?)\]\.join\(","\);/);
  assert.ok(match, "LIST_COLUMNS must exist");
  const columns = match[1];
  for (const forbidden of ["raw_json", "creative_urls"]) {
    assert.equal(columns.includes(`"${forbidden}"`), false, `${forbidden} must stay out of the list`);
  }
  for (const required of ["id", "competitor_name", "platform", "metrics", "image_urls", "advertiser_name"]) {
    assert.equal(columns.includes(`"${required}"`), true, `${required} is needed by the tiles`);
  }
});

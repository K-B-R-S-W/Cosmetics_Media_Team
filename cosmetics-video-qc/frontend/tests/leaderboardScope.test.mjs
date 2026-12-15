import test from "node:test";
import assert from "node:assert/strict";
import { buildLeaderboard } from "../src/lib/leaderboard.js";
import { buildScope } from "../src/lib/competitorScope.js";

const comp = (id, name, extra = {}) => ({
  id, name, is_own: false, is_active: true, is_direct: true, show_social: true, show_ads: true, show_product_intel: true, ...extra,
});
const post = (n, name, views) => ({
  id: `p${n}`, competitor_name: name, platform: "instagram", post_url: `https://x/${n}`,
  posted_at: new Date().toISOString(), views, likes: 1, comments: 0, shares: 0, saves: 0,
});
const snap = (id, followers) => ({ competitor_id: id, platform: "instagram", captured_at: new Date().toISOString(), followers });

const competitors = [comp("1", "Alpha"), comp("2", "Beta"), comp("3", "Giant", { is_direct: false }), comp("4", "Gone", { show_social: false })];
const posts = [post(1, "Alpha", 100), post(2, "Beta", 50), post(3, "Giant", 9000), post(4, "Gone", 7000)];
const snaps = [snap("1", 500), snap("2", 300), snap("3", 900000), snap("4", 800000)];

test("hidden brands vanish and a non-direct brand is listed without a rank", () => {
  const out = buildLeaderboard(posts, competitors, snaps, { platform: "instagram", scope: buildScope(competitors) });
  const byName = Object.fromEntries(out.rows.map((r) => [r.account, r]));
  assert.deepEqual(Object.keys(byName).sort(), ["Alpha", "Beta", "Giant"]);
  assert.equal(byName.Alpha.rank, 1);
  assert.equal(byName.Beta.rank, 2);
  assert.equal(byName.Giant.rank, null);
  assert.equal(byName.Giant.referenceOnly, true);
});

test("no scope keeps the old behaviour: everyone ranked", () => {
  const out = buildLeaderboard(posts, competitors, snaps, { platform: "instagram" });
  assert.equal(out.rows.length, 4);
  assert.ok(out.rows.every((r) => r.rank !== null));
});

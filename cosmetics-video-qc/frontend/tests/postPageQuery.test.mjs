import test from "node:test";
import assert from "node:assert/strict";

import { fetchOrderedPostPage } from "../src/lib/postPageQuery.js";
import { paginatePosts, sortPosts } from "../src/lib/postOrdering.js";
import { createServerTiming } from "../src/lib/serverTiming.js";

const ROWS = [
  { id: "a", platform: "instagram", competitor_name: "x", posted_at: "2026-01-03T00:00:00Z", post_date: null, content_type: "reel", likes: 5, views: 100, comments: 1, shares: 1 },
  { id: "b", platform: "instagram", competitor_name: "x", posted_at: null, post_date: "2026-01-04", content_type: "reel", likes: 5, views: 100, comments: 1, shares: 1 },
  { id: "c", platform: "instagram", competitor_name: "x", posted_at: "2026-01-02T00:00:00Z", post_date: null, content_type: "post", likes: 9, views: 300, comments: 2, shares: 2 },
  { id: "d", platform: "instagram", competitor_name: "x", posted_at: null, post_date: null, content_type: null, likes: null, views: null, comments: null, shares: null },
  { id: "e", platform: "instagram", competitor_name: "x", posted_at: "2026-01-01T00:00:00Z", post_date: null, content_type: "post", likes: 9, views: 100, comments: 3, shares: 3 },
];

function compare(order, a, b) {
  const left = a[order.column];
  const right = b[order.column];
  const leftNull = left === null || left === undefined || left === "";
  const rightNull = right === null || right === undefined || right === "";
  if (leftNull || rightNull) {
    if (leftNull && rightNull) return 0;
    return leftNull ? (order.nullsFirst ? -1 : 1) : (order.nullsFirst ? 1 : -1);
  }
  if (left === right) return 0;
  return (left < right) === order.ascending ? -1 : 1;
}

function fakeSupabase(rows, state) {
  function makeQuery() {
    const filters = [];
    const orders = [];
    let range = null;
    let countMode = false;
    const query = {
      select(_columns, options = {}) {
        if (options.count) countMode = true;
        return query;
      },
      eq(column, value) { filters.push((row) => row[column] === value); return query; },
      not(column, op, value) {
        if (op === "is" && value === null) filters.push((row) => row[column] !== null && row[column] !== undefined);
        return query;
      },
      is(column, value) {
        if (value === null) filters.push((row) => row[column] === null || row[column] === undefined);
        return query;
      },
      order(column, options = {}) {
        orders.push({ column, ascending: options.ascending !== false, nullsFirst: options.nullsFirst === true });
        return query;
      },
      range(from, to) {
        range = [from, to];
        return execute();
      },
      then(resolve, reject) {
        execute().then(resolve, reject);
      },
    };

    async function execute() {
      state.active += 1;
      state.maxActive = Math.max(state.maxActive, state.active);
      await new Promise((resolve) => setImmediate(resolve));
      state.active -= 1;
      let out = rows.filter((row) => filters.every((filter) => filter(row)));
      if (orders.length) {
        out = [...out].sort((a, b) => {
          for (const order of orders) {
            const result = compare(order, a, b);
            if (result) return result;
          }
          return 0;
        });
      }
      if (countMode) return { count: out.length, data: out, error: null };
      const [from, to] = range || [0, out.length - 1];
      return { data: out.slice(from, to + 1), error: null };
    }

    return query;
  }

  return { from: makeQuery };
}
for (const sort of ["newest", "oldest", "likes", "views"]) {
  test(`${sort} DB page equals the full in-memory sort`, async () => {
    const state = { active: 0, maxActive: 0 };
    const page = await fetchOrderedPostPage(fakeSupabase(ROWS, state), {
      platform: "all", sort, limit: 2, offset: 1, contentType: "all", scope: "all", totalWhenUnfiltered: ROWS.length,
    });
    const expected = paginatePosts(sortPosts(ROWS, sort), { offset: 1, limit: 2 });
    assert.equal(page.mode, "db");
    assert.deepEqual(page.rows.map((row) => row.id), expected.rows.map((row) => row.id));
    assert.equal(page.total, ROWS.length);
    assert.ok(state.maxActive <= 4, `expected parallel reads, saw ${state.maxActive} active`);
  });
}

test("content-type filtering is pushed into the DB page", async () => {
  const state = { active: 0, maxActive: 0 };
  const page = await fetchOrderedPostPage(fakeSupabase(ROWS, state), {
    platform: "all", sort: "newest", limit: 10, offset: 0, contentType: "reel", scope: "all",
  });
  assert.deepEqual(page.rows.map((row) => row.id), ["b", "a"]);
  assert.equal(page.total, 2);
});

test("engagement and unclassified keep the exact fallback path", async () => {
  const state = { active: 0, maxActive: 0 };
  assert.equal((await fetchOrderedPostPage(fakeSupabase(ROWS, state), {
    sort: "engagement", contentType: "all", scope: "all",
  })).mode, "fallback");
  assert.equal((await fetchOrderedPostPage(fakeSupabase(ROWS, state), {
    sort: "newest", contentType: "unclassified", scope: "all",
  })).mode, "fallback");
});

test("Server-Timing contains step names and durations only", async () => {
  const timing = createServerTiming();
  await timing.measure("page", async () => 1);
  await timing.measure("bad name!", async () => 2);
  assert.match(timing.header(), /^page;dur=\d/);
  assert.match(timing.header(), /bad_name_;dur=\d/);
  assert.doesNotMatch(timing.header(), /captain|caption|id=/i);
});

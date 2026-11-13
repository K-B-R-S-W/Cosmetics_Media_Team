import test from "node:test";
import assert from "node:assert/strict";

import { enqueueDueRuns } from "../src/lib/competitorCron.js";

const NOW = Date.parse("2026-11-15T03:00:00Z"); // Sunday 08:30 Sri Lanka

function value(overrides = {}) {
  return {
    enabled: true,
    weekday: 0,
    scan_organic: true,
    scan_ads: false,
    scan_profiles: false,
    days: 7,
    last_enqueued_at: null,
    last_ads_enqueued_at: null,
    last_profiles_enqueued_at: null,
    ...overrides,
  };
}

class FakeQuery {
  constructor(db, table) {
    this.db = db;
    this.table = table;
    this.operation = null;
    this.row = null;
    this.filters = [];
  }

  select() {
    this.operation = "select";
    return this;
  }

  insert(row) {
    this.operation = "insert";
    this.row = row;
    return this;
  }

  upsert(row) {
    this.operation = "upsert";
    this.row = row;
    return this;
  }

  in(column, values) {
    this.filters.push([column, values]);
    return this;
  }

  limit() {
    return this;
  }

  then(resolve, reject) {
    this.execute().then(resolve, reject);
  }

  async execute() {
    if (this.operation === "select") {
      let rows = this.db.active;
      for (const [column, values] of this.filters) {
        rows = rows.filter((row) => values.includes(row[column]));
      }
      return { data: rows.slice(0, 1), error: null };
    }
    if (this.operation === "insert") {
      if (this.db.insertError) return { data: null, error: new Error(this.db.insertError) };
      this.db.inserts.push({ table: this.table, row: this.row });
      return { data: [this.row], error: null };
    }
    if (this.operation === "upsert") {
      this.db.upserts.push({ table: this.table, row: this.row });
      return { data: [], error: null };
    }
    throw new Error(`unexpected ${this.operation} on ${this.table}`);
  }
}

class FakeSupabase {
  constructor({ active = [], insertError = null } = {}) {
    this.active = active;
    this.insertError = insertError;
    this.inserts = [];
    this.upserts = [];
  }

  from(table) {
    return new FakeQuery(this, table);
  }
}

test("a due profiles slot enqueues one competitor_profiles run and stamps it", async () => {
  const supabase = new FakeSupabase();
  const result = await enqueueDueRuns({
    supabase,
    value: value({ scan_organic: false, scan_profiles: true }),
    now: NOW,
    newId: () => "run-p",
  });

  assert.equal(result.enqueued, 1);
  assert.equal(result.runs[0].runType, "competitor_profiles");
  assert.equal(result.runs[0].markProfiles, true);
  assert.equal(supabase.inserts[0].row.run_type, "competitor_profiles");
  assert.equal(supabase.inserts[0].row.platform, "all");
  assert.equal(supabase.inserts[0].row.status, "queued");
  assert.equal(supabase.upserts[0].row.value.last_profiles_enqueued_at, new Date(NOW).toISOString());
  assert.equal(supabase.upserts[0].row.value.last_enqueued_at, null);
});

test("a queued profiles run skips the profiles slot", async () => {
  const supabase = new FakeSupabase({
    active: [{ id: "run-old", run_type: "competitor_profiles", status: "queued" }],
  });
  const result = await enqueueDueRuns({
    supabase,
    value: value({ scan_organic: false, scan_profiles: true }),
    now: NOW,
    newId: () => "run-new",
  });

  assert.equal(result.enqueued, 0);
  assert.equal(result.reason, "already_running");
  assert.equal(result.skipped[0].runId, "run-old");
  assert.equal(supabase.inserts.length, 0);
  assert.equal(supabase.upserts.length, 0);
});

test("organic and profiles due in one tick enqueue two runs and stamp both", async () => {
  const supabase = new FakeSupabase();
  let next = 0;
  const result = await enqueueDueRuns({
    supabase,
    value: value({ scan_organic: true, scan_profiles: true }),
    now: NOW,
    newId: () => `run-${++next}`,
  });

  assert.equal(result.enqueued, 2);
  assert.deepEqual(result.runs.map((run) => run.runType), ["competitor_posts", "competitor_profiles"]);
  const settings = supabase.upserts[0].row.value;
  assert.equal(settings.last_enqueued_at, new Date(NOW).toISOString());
  assert.equal(settings.last_profiles_enqueued_at, new Date(NOW).toISOString());
});

test("a running posts run blocks organic but not the independent profiles run", async () => {
  const supabase = new FakeSupabase({
    active: [{ id: "run-posts", run_type: "competitor_posts", status: "running" }],
  });
  const result = await enqueueDueRuns({
    supabase,
    value: value({ scan_organic: true, scan_profiles: true }),
    now: NOW,
    newId: () => "run-p",
  });

  assert.equal(result.enqueued, 1);
  assert.equal(result.runs[0].runType, "competitor_profiles");
  assert.equal(result.skipped[0].runType, "competitor_posts");
});

test("disabled or absent schedules enqueue nothing", async () => {
  const supabase = new FakeSupabase();
  const disabled = await enqueueDueRuns({ supabase, value: value({ enabled: false, scan_profiles: true }), now: NOW });
  assert.equal(disabled.enqueued, 0);
  assert.equal(disabled.reason, "not_due");
  const missing = await enqueueDueRuns({ supabase, value: null, now: NOW });
  assert.equal(missing.enqueued, 0);
  assert.equal(supabase.inserts.length, 0);
});

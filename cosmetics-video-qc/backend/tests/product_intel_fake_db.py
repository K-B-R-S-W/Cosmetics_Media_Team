"""A tiny in-memory Supabase-shaped client for Product Intel tests.

Only the query shapes the repository uses are implemented. It is intentionally
not a general PostgREST emulator; tests that need a different shape should use
an explicit fake in the test file.
"""

from __future__ import annotations

import copy
import uuid
from datetime import datetime, timezone


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


class FakeResult:
    def __init__(self, data=None, count=None):
        self.data = data
        self.count = count


class FakeQuery:
    def __init__(self, db: "FakeDb", table: str):
        self.db = db
        self.table = table
        self.op = "select"
        self.columns = "*"
        self.payload = None
        self.conflict = None
        self.filters = []
        self.order_by = None
        self.order_desc = False
        self.limit_n = None
        self.offset_n = 0
        self.single = False
        self.count_mode = None
        self.head = False

    def select(self, columns="*", count=None, head=False):
        self.op = "select"
        self.columns = columns
        self.count_mode = count
        self.head = head
        return self

    def insert(self, payload):
        self.op = "insert"
        self.payload = payload
        return self

    def upsert(self, payload, on_conflict=None):
        self.op = "upsert"
        self.payload = payload
        self.conflict = on_conflict
        return self

    def update(self, payload):
        self.op = "update"
        self.payload = payload
        return self

    def delete(self):
        self.op = "delete"
        return self

    def eq(self, column, value):
        self.filters.append(("eq", column, value))
        return self

    def in_(self, column, values):
        self.filters.append(("in", column, list(values)))
        return self

    def gte(self, column, value):
        self.filters.append(("gte", column, value))
        return self

    def gt(self, column, value):
        self.filters.append(("gt", column, value))
        return self

    def lt(self, column, value):
        self.filters.append(("lt", column, value))
        return self

    @property
    def not_(self):
        self._negate = True
        return self

    def is_(self, column, value):
        kind = "not_null" if getattr(self, "_negate", False) else "is_null"
        self._negate = False
        assert value == "null"
        self.filters.append((kind, column, None))
        return self

    def order(self, column, desc=False):
        self.order_by = column
        self.order_desc = bool(desc)
        return self

    def limit(self, n):
        self.limit_n = int(n)
        return self

    def range(self, start, end):
        self.offset_n = int(start)
        self.limit_n = int(end) - int(start) + 1
        return self

    def maybe_single(self):
        self.single = True
        return self

    def _matches(self, row):
        for kind, column, value in self.filters:
            actual = row.get(column)
            if kind == "is_null" and actual is not None:
                return False
            if kind == "not_null" and actual is None:
                return False
            if kind == "eq" and actual != value:
                return False
            if kind == "in" and actual not in value:
                return False
            if kind == "gte" and str(actual or "") < str(value):
                return False
            if kind == "gt" and str(actual or "") <= str(value):
                return False
            if kind == "lt" and str(actual or "") >= str(value):
                return False
        return True

    def _rows(self):
        return self.db.tables.setdefault(self.table, [])

    def _next_id(self):
        return str(uuid.uuid4())

    def _insert_one(self, payload):
        row = copy.deepcopy(payload)
        row.setdefault("id", self._next_id())
        row.setdefault("created_at", _now())
        self._rows().append(row)
        return row

    def execute(self):
        rows = self._rows()
        if self.op == "insert":
            payload = self.payload
            inserted = []
            for item in payload if isinstance(payload, list) else [payload]:
                if self.table == "product_intel_checks" and any(
                    (row.get("own_product_id") or row.get("product_handle"))
                    == (item.get("own_product_id") or item.get("product_handle"))
                    and row.get("status") in ("queued", "running")
                    for row in rows
                ):
                    raise RuntimeError(
                        "duplicate key value violates unique constraint "
                        "uq_product_intel_checks_active_product"
                    )
                if self.table == "product_intel_scan_jobs":
                    for existing in rows:
                        if existing.get("store_id") == item.get("store_id") and existing.get(
                            "status"
                        ) in ("queued", "running"):
                            raise RuntimeError(
                                "duplicate key value violates unique constraint "
                                "uq_product_intel_scan_jobs_active_store"
                            )
                        if existing.get("scan_id") == item.get("scan_id") and existing.get(
                            "store_id"
                        ) == item.get("store_id"):
                            raise RuntimeError(
                                "duplicate key value violates unique constraint "
                                "product_intel_scan_jobs_scan_id_store_id_key"
                            )
                inserted.append(self._insert_one(item))
            return FakeResult(inserted)

        if self.op == "upsert":
            payload = self.payload
            items = payload if isinstance(payload, list) else [payload]
            keys = [k.strip() for k in (self.conflict or "id").split(",")]
            upserted = []
            for item in items:
                match = None
                for row in rows:
                    if all(row.get(key) == item.get(key) for key in keys):
                        match = row
                        break
                if match is None:
                    upserted.append(self._insert_one(item))
                else:
                    match.update(copy.deepcopy(item))
                    match.setdefault("id", self._next_id())
                    upserted.append(match)
            return FakeResult(upserted)

        if self.op == "update":
            updated = []
            for row in rows:
                if self._matches(row):
                    row.update(copy.deepcopy(self.payload or {}))
                    updated.append(row)
            return FakeResult(updated)

        if self.op == "delete":
            removed = [row for row in rows if self._matches(row)]
            self.db.tables[self.table] = [row for row in rows if not self._matches(row)]
            return FakeResult(removed)

        selected = [row for row in rows if self._matches(row)]
        if self.order_by:
            selected.sort(
                key=lambda row: str(row.get(self.order_by) or ""),
                reverse=self.order_desc,
            )
        if self.offset_n:
            selected = selected[self.offset_n:]
        if self.limit_n is not None:
            selected = selected[: self.limit_n]
        selected = copy.deepcopy(selected)
        if self.head:
            return FakeResult([], count=len(selected))
        if self.single:
            return FakeResult(selected[0] if selected else None)
        return FakeResult(selected)


class FakeRpc:
    def __init__(self, db: "FakeDb", name: str, params: dict):
        self.db = db
        self.name = name
        self.params = params

    def execute(self):
        handler = self.db.rpc_handlers.get(self.name)
        if handler is None:
            return FakeResult([])
        return FakeResult(handler(self.db, self.params))


class FakeDb:
    def __init__(self, tables=None):
        self.tables = {name: copy.deepcopy(rows) for name, rows in (tables or {}).items()}
        self.rpc_handlers = {}

    def table(self, name):
        return FakeQuery(self, name)

    def rpc(self, name, params=None):
        return FakeRpc(self, name, params or {})


def claim_next_product_intel_job(db: FakeDb, params: dict):
    """Mirror the SQL claim for repository tests."""
    worker_id = params.get("p_worker_id")
    for row in db.tables.setdefault("product_intel_scan_jobs", []):
        if row.get("status") != "queued" or row.get("cancel_requested"):
            continue
        row["status"] = "running"
        row["worker_id"] = worker_id
        row["started_at"] = row.get("started_at") or _now()
        return [copy.deepcopy(row)]
    return []


def claim_next_product_intel_check(db: FakeDb, params: dict):
    """Mirror the SQL claim from migration 062."""
    for row in db.tables.setdefault("product_intel_checks", []):
        if row.get("status") != "queued":
            continue
        row["status"] = "running"
        row["worker_id"] = params.get("p_worker_id")
        row["started_at"] = row["heartbeat_at"] = _now()
        return [copy.deepcopy(row)]
    return []

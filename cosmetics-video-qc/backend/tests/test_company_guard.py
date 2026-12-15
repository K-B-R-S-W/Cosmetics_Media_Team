"""One deployment, one company: the guard refuses a mismatched or unlabelled database."""

from __future__ import annotations

import pytest

import company_guard as guard
from db import company_init


class _Q:
    def __init__(self, db, table):
        self.db, self.table, self.op, self.payload, self.filters = db, table, "select", None, {}

    def select(self, *_a):
        return self

    def eq(self, col, value):
        self.filters[col] = value
        return self

    def limit(self, _n):
        return self

    def upsert(self, payload, **_k):
        self.op, self.payload = "upsert", payload
        return self

    def delete(self):
        self.op = "delete"
        return self

    def execute(self):
        rows = self.db.tables.setdefault(self.table, [])
        if self.op == "upsert":
            rows[:] = [r for r in rows if r.get("key") != self.payload["key"]] + [self.payload]
            return type("R", (), {"data": [self.payload]})()
        if self.op == "delete":
            rows[:] = [r for r in rows if not all(r.get(k) == v for k, v in self.filters.items())]
            return type("R", (), {"data": []})()
        return type("R", (), {"data": [r for r in rows if all(r.get(k) == v for k, v in self.filters.items())]})()


class _Db:
    def __init__(self, **tables):
        self.tables = {k: list(v) for k, v in tables.items()}

    def table(self, name):
        return _Q(self, name)


def test_guard_is_off_when_company_key_is_not_set():
    assert guard.check_company(_Db(), env={}) == "disabled"
    assert guard.enforce(_Db(), env={}) == "disabled"


def test_matching_key_passes():
    db = _Db(settings=[{"key": "company_key", "value": {"key": "cosmetics"}}])
    assert guard.check_company(db, env={"COMPANY_KEY": "Cosmetics"}) == "ok"


def test_a_different_company_is_refused():
    db = _Db(settings=[{"key": "company_key", "value": {"key": "cosmetics"}}])
    with pytest.raises(guard.CompanyMismatch, match="belongs to 'cosmetics'"):
        guard.check_company(db, env={"COMPANY_KEY": "supplement-vault"})


def test_an_empty_database_is_labelled_on_first_run():
    db = _Db(competitors=[], competitor_posts=[])
    assert guard.check_company(db, env={"COMPANY_KEY": "supplement-vault"}) == "written"
    assert guard.read_database_company(db) == "supplement-vault"


def test_a_database_with_data_and_no_key_is_refused_not_silently_labelled():
    db = _Db(competitors=[{"name": "Alpha"}])
    with pytest.raises(guard.CompanyMismatch, match="company_init"):
        guard.check_company(db, env={"COMPANY_KEY": "supplement-vault"})
    assert guard.read_database_company(db) is None


def test_a_bad_key_shape_is_rejected():
    with pytest.raises(guard.CompanyMismatch):
        guard.expected_company({"COMPANY_KEY": "Bad Key!"})


def test_an_unreachable_database_does_not_block_startup_but_a_mismatch_does():
    class Broken:
        def table(self, _n):
            raise RuntimeError("down")

    assert guard.enforce(Broken(), env={"COMPANY_KEY": "cosmetics"}) == "unchecked"
    db = _Db(settings=[{"key": "company_key", "value": {"key": "cosmetics"}}])
    with pytest.raises(guard.CompanyMismatch):
        guard.enforce(db, env={"COMPANY_KEY": "supplement-vault"})


def test_migration_runner_check_refuses_other_company_and_tolerates_a_new_database():
    class Cur:
        def __init__(self, answers):
            self.answers = list(answers)

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def execute(self, *_a):
            pass

        def fetchone(self):
            return self.answers.pop(0)

    class Conn:
        def __init__(self, answers):
            self.answers = answers

        def cursor(self):
            return Cur(self.answers)

    env = {"COMPANY_KEY": "supplement-vault"}
    assert guard.check_company_sql(Conn([(False,)]), env=env) == "new"
    assert guard.check_company_sql(Conn([(True,), ({"key": "supplement-vault"},)]), env=env) == "ok"
    assert guard.check_company_sql(Conn([(True,), None]), env=env) == "unlabelled"
    with pytest.raises(guard.CompanyMismatch):
        guard.check_company_sql(Conn([(True,), ({"key": "cosmetics"},)]), env=env)
    assert guard.check_company_sql(Conn([]), env={}) == "disabled"


def test_company_init_removes_only_unused_seed_stores():
    db = _Db(
        product_intel_stores=[
            {"id": "1", "domain": "unused.lk", "is_own": False},
            {"id": "2", "domain": "scanned.lk", "is_own": False},
            {"id": "3", "domain": "mine.lk", "is_own": True},
        ],
        product_intel_store_scans=[{"id": "x", "store_id": "2"}],
    )
    removable, kept = company_init.untouched_seed_stores(db)
    assert [s["domain"] for s in removable] == ["unused.lk"]
    assert sorted(s["domain"] for s in kept) == ["mine.lk", "scanned.lk"]

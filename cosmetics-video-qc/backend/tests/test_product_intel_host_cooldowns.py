"""The persistent Product Intel per-host 429 cooldown (migration 051).

The live proof needs the migration applied; these tests cover everything that
does not: the extend-only rule, the hostname key, and the fact that a stop or a
cancelled scan cannot remove a window.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest

from db.migrate import destructive_reasons, non_idempotent_reasons
from product_intel import repository as repo
from product_intel.host_cooldowns import DbHostCooldownStore, MemoryHostCooldownStore
from product_intel.polite_http import normalise_host
from tests.product_intel_fake_db import FakeDb

DB_DIR = Path(__file__).resolve().parents[1] / "db"
MIGRATION = DB_DIR / "migration_051_product_intel_host_cooldowns.sql"
DOWN = DB_DIR / "migration_051_product_intel_host_cooldowns_down.sql"


# ------------------------------------------------------------- migration 051 ---


def test_the_migration_is_additive_and_idempotent():
    sql = MIGRATION.read_text(encoding="utf-8")
    assert destructive_reasons(sql) == []
    assert non_idempotent_reasons(sql) == []


def test_the_migration_has_a_down_file():
    assert DOWN.exists()
    assert "DROP TABLE IF EXISTS public.product_intel_host_cooldowns" in DOWN.read_text(
        encoding="utf-8"
    )


def test_the_table_is_keyed_by_hostname_only():
    sql = MIGRATION.read_text(encoding="utf-8")
    assert "host TEXT PRIMARY KEY" in sql
    # A store id or a scan id would fragment the window; the host is the key.
    assert "store_id" not in sql
    assert "scan_id" not in sql


def test_the_table_has_rls_and_service_role_grants():
    sql = MIGRATION.read_text(encoding="utf-8")
    assert (
        "ALTER TABLE public.product_intel_host_cooldowns ENABLE ROW LEVEL SECURITY" in sql
    )
    assert (
        "REVOKE ALL ON public.product_intel_host_cooldowns FROM PUBLIC, anon, authenticated"
        in sql
    )
    assert (
        "GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_host_cooldowns TO service_role"
        in sql
    )


def test_the_write_function_only_ever_extends_the_window():
    sql = MIGRATION.read_text(encoding="utf-8")
    # ON CONFLICT ... DO UPDATE ... WHERE existing < proposed is the atomic
    # "extend only" rule: a shorter window can never overwrite a longer one.
    assert re.search(
        r"ON CONFLICT \(host\) DO UPDATE[\s\S]{0,400}?"
        r"WHERE existing\.cooldown_until < EXCLUDED\.cooldown_until",
        sql,
    )


def test_no_migration_ever_clears_a_cooldown_row():
    sql = MIGRATION.read_text(encoding="utf-8")
    statements = re.sub(r"--[^\n]*", " ", sql)
    assert "DELETE FROM public.product_intel_host_cooldowns" not in statements


# ------------------------------------------------------------- memory store ---


def test_the_memory_store_is_extend_only():
    store = MemoryHostCooldownStore()
    assert store.get_until("shop.test") is None
    assert store.set_until("shop.test", 100.0) == 100.0
    assert store.set_until("shop.test", 50.0) == 100.0
    assert store.get_until("shop.test") == 100.0
    assert store.set_until("shop.test", 200.0) == 200.0


# --------------------------------------------------------------- repository ---


def test_a_saved_cooldown_is_read_back_by_hostname():
    db = FakeDb({repo.HOST_COOLDOWNS: []})
    until = 1_800_000_000.0
    saved = repo.set_host_cooldown("Shop.Test", until, reason="http_429", db=db)
    assert saved == pytest.approx(until, abs=1)
    assert repo.get_host_cooldown("shop.test", db=db) == pytest.approx(until, abs=1)
    # The key is the normalized hostname, not the raw input.
    assert db.tables[repo.HOST_COOLDOWNS][0]["host"] == "shop.test"


def test_a_shorter_cooldown_does_not_replace_a_longer_one():
    db = FakeDb({repo.HOST_COOLDOWNS: []})
    repo.set_host_cooldown("shop.test", 1_800_000_300.0, db=db)
    repo.set_host_cooldown("shop.test", 1_800_000_060.0, db=db)
    stored = repo.get_host_cooldown("shop.test", db=db)
    assert stored == pytest.approx(1_800_000_300.0, abs=1)
    assert len(db.tables[repo.HOST_COOLDOWNS]) == 1


def test_a_longer_cooldown_extends_the_stored_one():
    db = FakeDb({repo.HOST_COOLDOWNS: []})
    repo.set_host_cooldown("shop.test", 1_800_000_060.0, db=db)
    repo.set_host_cooldown("shop.test", 1_800_000_600.0, db=db)
    assert repo.get_host_cooldown("shop.test", db=db) == pytest.approx(
        1_800_000_600.0, abs=1
    )


def test_a_host_with_no_row_has_no_cooldown():
    db = FakeDb({repo.HOST_COOLDOWNS: []})
    assert repo.get_host_cooldown("nothing.test", db=db) is None


def test_clearing_is_an_explicit_operator_action_only():
    db = FakeDb({repo.HOST_COOLDOWNS: []})
    repo.set_host_cooldown("shop.test", 1_800_000_060.0, db=db)
    assert repo.clear_host_cooldown("shop.test", db=db) is True
    assert repo.get_host_cooldown("shop.test", db=db) is None
    # Nothing in the scraping path calls it: the cooldown survives a stop.
    source = Path(repo.__file__).read_text(encoding="utf-8")
    assert source.count("clear_host_cooldown") == 1  # the definition only


def test_the_db_store_never_raises_on_a_broken_database():
    class Broken:
        def table(self, name):
            raise RuntimeError("database is down")

        def rpc(self, name, params=None):
            raise RuntimeError("database is down")

    store = DbHostCooldownStore(Broken())
    # A read failure means "no cooldown"; a write failure is swallowed so that
    # pacing still works for the rest of the scan.
    assert store.get_until("shop.test") is None
    assert store.set_until("shop.test", 1_800_000_060.0) is None


def test_the_normalised_key_drops_scheme_port_and_case():
    assert normalise_host("HTTPS://Shop.Test:443/products") == "shop.test"
    assert normalise_host("shop.test.") == "shop.test"
    assert normalise_host("") == ""
    assert normalise_host(None) == ""

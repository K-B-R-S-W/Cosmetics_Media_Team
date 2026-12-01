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
from product_intel.polite_http import PoliteHttp, normalise_host
from tests.product_intel_fake_db import FakeDb
from tests.product_intel_fake_http import FakeResponse, FakeSession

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


def test_the_definer_function_pins_a_safe_search_path():
    """SECURITY DEFINER must not inherit the caller's search_path."""
    sql = MIGRATION.read_text(encoding="utf-8")
    assert "SECURITY DEFINER" in sql
    # A pinned path ending in pg_temp stops a temp schema from shadowing the
    # table the function writes to.
    assert re.search(r"SET search_path = public, pg_temp", sql)
    assert "SET search_path = public" in sql


def test_only_service_role_may_execute_the_function():
    sql = MIGRATION.read_text(encoding="utf-8")
    assert re.search(
        r"REVOKE ALL ON FUNCTION public\.set_product_intel_host_cooldown\(TEXT, TIMESTAMPTZ, TEXT\)"
        r"\s+FROM PUBLIC, anon, authenticated",
        sql,
    )
    assert re.search(
        r"GRANT EXECUTE ON FUNCTION public\.set_product_intel_host_cooldown\(TEXT, TIMESTAMPTZ, TEXT\)"
        r"\s+TO service_role",
        sql,
    )
    # No other role is granted execute on it.
    grants = re.findall(r"GRANT EXECUTE ON FUNCTION[^;]+;", sql)
    assert len(grants) == 1
    assert "TO service_role" in grants[0]


def test_the_table_permissions_match_the_other_product_intel_tables():
    """Same RLS + grant shape as migration 033, nothing broader."""
    sql = MIGRATION.read_text(encoding="utf-8")
    reference = (DB_DIR / "migration_033_product_intel_scans.sql").read_text(encoding="utf-8")
    for fragment in (
        "ENABLE ROW LEVEL SECURITY",
        "REVOKE ALL ON public.product_intel_host_cooldowns FROM PUBLIC, anon, authenticated",
        "GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_intel_host_cooldowns TO service_role",
    ):
        assert fragment in sql, fragment
    # The conventions this mirrors are the ones 033 established.
    assert "ENABLE ROW LEVEL SECURITY" in reference
    assert "FROM PUBLIC, anon, authenticated" in reference
    assert "TO service_role" in reference
    # No policy is created: Product Intel tables are service-role only.
    assert "CREATE POLICY" not in sql


def test_the_migration_has_no_transaction_wrapper_of_its_own():
    """The runner owns the transaction; an internal COMMIT would break it.

    (The word BEGIN inside the plpgsql body is fine: it is the function block.)
    """
    from db.migrate import strip_transaction_wrapper

    sql = MIGRATION.read_text(encoding="utf-8")
    # Must not raise "migration contains an internal COMMIT/ROLLBACK".
    body = strip_transaction_wrapper(sql)
    assert "COMMIT;" not in body


# ------------------------------------------- deployment-order interaction ----


def test_apply_without_only_would_also_attempt_other_pending_migrations():
    """`--apply` is not scoped to 051; deployment must use `--only`.

    The runner skips recorded migrations and otherwise applies every pending one
    in numeric order, including deliberately held-out files such as 031 (which
    carries its own BEGIN/COMMIT and is refused inside the runner's transaction).
    """
    from db import migrate

    numbers = [migration.number for migration in migrate.discover()]
    assert 51 in numbers
    # Anything numbered below 51 and unrecorded would be attempted first.
    assert any(number < 51 for number in numbers)

    source = Path(migrate.__file__).read_text(encoding="utf-8")
    assert "--only" in source
    assert "only=args.only" in source


def test_the_runner_can_address_migration_051_by_name():
    from db import migrate

    names = {migration.name for migration in migrate.discover()}
    assert "migration_051_product_intel_host_cooldowns.sql" in names
    # --only refuses a name that is not a real file, so the exact name matters.
    assert MIGRATION.name in names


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


# ----------------------------------------- the atomic RPC and its fallbacks ---
#
# The function returns a bare JSON scalar (RETURNS TIMESTAMPTZ). _data() only
# understands a row set and silently returns [] for a scalar, which made every
# write fall through to the non-atomic read-modify-write path. These pin the
# scalar read so the atomic path actually runs.


class _ScalarRpcDb(FakeDb):
    """A DB whose RPC returns a bare scalar, exactly as PostgREST does."""

    def __init__(self, tables=None, *, value="2030-03-17T17:46:40+00:00", boom=None):
        super().__init__(tables)
        self.value = value
        self.boom = boom
        self.rpc_calls: list[tuple[str, dict]] = []

    def rpc(self, name, params=None):
        self.rpc_calls.append((name, dict(params or {})))
        db = self

        class _Query:
            def execute(self):
                if db.boom is not None:
                    raise db.boom

                class _Result:
                    data = db.value

                return _Result()

        return _Query()


# The epoch of the scalar this fake returns; deliberately later than every
# instant the tests below propose, so "the RPC's answer won" is unambiguous.
RPC_END = 1_900_000_000.0


def test_the_rpc_scalar_return_value_is_read_not_discarded():
    db = _ScalarRpcDb({repo.HOST_COOLDOWNS: []})
    result = repo.set_host_cooldown("shop.test", 1_800_000_000.0, db=db)
    assert result == pytest.approx(RPC_END, abs=1)
    assert len(db.rpc_calls) == 1
    # Not one table write: the atomic function did the work.
    assert db.tables[repo.HOST_COOLDOWNS] == []


def test_the_rpc_extends_without_a_read_modify_write_race():
    """A shorter proposal must not overwrite the longer window the RPC returned."""
    db = _ScalarRpcDb({repo.HOST_COOLDOWNS: []})
    # The function reports a window later than the proposed instant, which is
    # what happens when another worker recorded the longer one first.
    returned = repo.set_host_cooldown("shop.test", 1_800_000_060.0, db=db)
    assert returned == pytest.approx(RPC_END, abs=1)
    assert db.tables[repo.HOST_COOLDOWNS] == []


def test_the_rpc_receives_the_normalised_host_and_an_iso_instant():
    db = _ScalarRpcDb({repo.HOST_COOLDOWNS: []})
    repo.set_host_cooldown("HTTPS://Shop.Test:443/x", 1_800_000_000.0, reason="http_429", db=db)
    name, params = db.rpc_calls[0]
    assert name == repo.SET_HOST_COOLDOWN_RPC
    assert params["p_host"] == "shop.test"
    assert params["p_until"].startswith("2027-01-15T08:00:00")
    assert params["p_reason"] == "http_429"


def test_a_missing_function_falls_back_to_an_extend_only_upsert():
    """TABLE PRESENT, FUNCTION MISSING: the not-yet-migrated shape."""
    db = _ScalarRpcDb(
        {repo.HOST_COOLDOWNS: []},
        boom=RuntimeError("PGRST202: Could not find the function"),
    )
    result = repo.set_host_cooldown("shop.test", 1_800_000_300.0, db=db)
    assert result == pytest.approx(1_800_000_300.0, abs=1)
    # The fallback did write the row.
    assert len(db.tables[repo.HOST_COOLDOWNS]) == 1
    assert db.tables[repo.HOST_COOLDOWNS][0]["host"] == "shop.test"

    # And it is extend-only: a shorter proposal leaves the row alone.
    repo.set_host_cooldown("shop.test", 1_800_000_060.0, db=db)
    assert repo.get_host_cooldown("shop.test", db=db) == pytest.approx(1_800_000_300.0, abs=1)


def test_a_missing_table_degrades_to_in_memory_pacing_without_raising():
    """TABLE AND FUNCTION BOTH MISSING: the un-migrated shape, before 051."""

    class NoObjects:
        def table(self, name):
            raise RuntimeError(f"PGRST205: Could not find the table public.{name}")

        def rpc(self, name, params=None):
            raise RuntimeError(f"PGRST202: Could not find the function public.{name}")

    store = DbHostCooldownStore(NoObjects())
    assert store.get_until("shop.test") is None
    assert store.set_until("shop.test", 1_800_000_060.0) is None

    # The client still paces and still honours 429 in memory: the persistence
    # layer being absent must never turn into an exception or a crash.
    client = PoliteHttp(
        session=FakeSession(lambda url: FakeResponse(status_code=200, body=b"ok")),
        robots_enabled=False,
        min_interval_sec=0,
        sleep=lambda seconds: None,
        clock=lambda: 0.0,
        wall_clock=lambda: 0.0,
        host_cooldowns=store,
    )
    assert client.fetch("https://shop.test/a").ok is True


def test_supabase_being_unavailable_does_not_break_pacing():
    """TRANSIENT OUTAGE: reads and writes are best effort, never fatal."""

    class Down:
        def table(self, name):
            raise ConnectionError("connection refused")

        def rpc(self, name, params=None):
            raise ConnectionError("connection refused")

    store = DbHostCooldownStore(Down())
    assert store.get_until("shop.test") is None
    assert store.set_until("shop.test", 1_800_000_060.0) is None

    # A 429 during the outage is still handled in memory: the cooldown cannot be
    # persisted, but the retry is refused and the store stops safely.
    responses = [
        FakeResponse(status_code=429, headers={"Retry-After": "600"}),
    ]
    client = PoliteHttp(
        session=FakeSession(lambda url: responses.pop(0)),
        robots_enabled=False,
        min_interval_sec=0,
        sleep=lambda seconds: None,
        clock=lambda: 0.0,
        wall_clock=lambda: 0.0,
        jitter=lambda: 0.0,
        host_cooldowns=store,
    )
    result = client.fetch("https://shop.test/products.json")
    assert result.blocked is True
    assert result.error_class == "http_429"
    assert result.retry_after_sec == 600.0


def test_a_cooldown_deferral_does_not_poison_the_robots_cache():
    """A deferred robots.txt must not be remembered as "allow everything"."""
    database = {"now": 1_800_000_000.0}
    calls: list[str] = []

    def router(url):
        calls.append(url)
        return FakeResponse(status_code=200, body=b"ok")

    store = MemoryHostCooldownStore({"shop.test": database["now"] + 600})
    client = PoliteHttp(
        session=FakeSession(router),
        robots_enabled=True,
        min_interval_sec=0,
        sleep=lambda seconds: database.__setitem__("now", database["now"] + seconds),
        clock=lambda: database["now"],
        wall_clock=lambda: database["now"],
        host_cooldowns=store,
    )

    deferred = client.fetch("https://shop.test/products.json")
    assert calls == [], "no request may be sent inside a saved cooldown"
    assert deferred.blocked is False
    assert deferred.error_class == "http_429_cooldown"
    assert client._robots == {}, "a deferred robots.txt must not be cached as allow-all"

    # Once the window ends, robots.txt is genuinely read — not skipped.
    database["now"] += 700
    store.values.clear()
    allowed = client.fetch("https://shop.test/products.json")
    assert allowed.ok is True
    assert calls[0] == "https://shop.test/robots.txt"

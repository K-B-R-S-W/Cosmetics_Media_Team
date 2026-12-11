"""Phase B migration guards for Product Intel (RUN 17).

These tests do not connect to a database. They pin the additive-only contract
and the RLS/claim-function conventions before the migrations are applied.
"""

from __future__ import annotations

import re
from pathlib import Path

from db.migrate import destructive_reasons, non_idempotent_reasons

DB_DIR = Path(__file__).resolve().parents[1] / "db"

MIGRATIONS = [
    "migration_032_product_intel_stores.sql",
    "migration_033_product_intel_scans.sql",
    "migration_034_product_intel_catalog.sql",
    "migration_035_product_intel_events.sql",
    "migration_036_product_intel_matching.sql",
    "migration_037_product_intel_spend.sql",
    # Conservative Shopify pacing: the persistent per-hostname 429 cooldown.
    "migration_051_product_intel_host_cooldowns.sql",
    # Monthly Bright Data credit budget: usage + audit tables, atomic reserve.
    "migration_053_product_intel_brightdata_budget.sql",
    # "Check price": the checks table, its claim function and the events columns.
    "migration_062_product_intel_checks.sql",
    "migration_064_product_intel_search.sql",
]

DOMAINS = [
    "cosmetics.lk",
    "angelsbeauty.lk",
    "beautyharbour.lk",
    "blushme.lk",
    "essentials.lk",
    "glowskinlk.com",
    "hibeauty.lk",
    "janet.lk",
    "kikibeauty.lk",
    "libertystore.lk",
    "luxessebeauty.lk",
    "naturalcosmeticslk.com",
    "orionxoxo.lk",
    "realcosmetics.lk",
    "runrabbit.lk",
    "lk.spaceylon.com",
    "watsans.lk",
]


def _read(name: str) -> str:
    return (DB_DIR / name).read_text(encoding="utf-8")


def _statements(name: str) -> str:
    """SQL without comments, so prose cannot trip a statement guard."""
    text = _read(name)
    text = re.sub(r"/\*.*?\*/", " ", text, flags=re.S)
    return re.sub(r"--[^\n]*", " ", text)


def _created_tables(sql: str) -> set[str]:
    tables = set()
    for line in sql.splitlines():
        stripped = line.strip()
        if stripped.upper().startswith("CREATE TABLE IF NOT EXISTS public."):
            name = stripped.split("public.", 1)[1].split()[0].strip("(")
            tables.add(name)
    return tables


def test_every_new_migration_passes_the_repo_scanner():
    for name in MIGRATIONS:
        sql = _read(name)
        assert destructive_reasons(sql) == [], name
        assert non_idempotent_reasons(sql) == [], name


def test_every_new_migration_has_a_down_file():
    for name in MIGRATIONS:
        down = DB_DIR / name.replace(".sql", "_down.sql")
        assert down.exists(), down.name
        assert "DROP TABLE IF EXISTS" in down.read_text(encoding="utf-8") or name.startswith(
            "migration_033"
        )


def test_no_existing_table_is_altered_or_written():
    for name in MIGRATIONS:
        sql = _statements(name)
        forbidden = [
            "ALTER TABLE public.competitors",
            "ALTER TABLE public.scraper_runs",
            "ALTER TABLE public.settings",
            "INSERT INTO public.competitors",
            "INSERT INTO public.settings",
            "UPDATE public.competitors",
            "UPDATE public.settings",
            "DELETE FROM public.competitors",
            "DELETE FROM public.settings",
            "scraper_runs",
            "run_type",
        ]
        for marker in forbidden:
            assert marker not in sql, f"{name} contains {marker}"


def test_every_new_table_has_rls_and_service_role_grants():
    for name in MIGRATIONS:
        sql = _read(name)
        for table in _created_tables(sql):
            assert f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY" in sql, table
            assert f"REVOKE ALL ON public.{table} FROM PUBLIC, anon, authenticated" in sql, table
            assert f"GRANT SELECT, INSERT, UPDATE, DELETE ON public.{table} TO service_role" in sql, table


def test_store_seed_has_the_seventeen_approved_domains_and_own_store():
    sql = _read("migration_032_product_intel_stores.sql")
    for domain in DOMAINS:
        assert f"'{domain}'" in sql, domain
    assert "('cosmetics.lk', 'Cosmetics.lk', true" in sql
    assert "u71ajc-11.myshopify.com" in sql
    assert "ON CONFLICT (domain) DO NOTHING" in sql


def test_own_variants_declares_brand_key_before_its_index():
    sql = _read("migration_034_product_intel_catalog.sql")
    block = sql.split(
        "CREATE TABLE IF NOT EXISTS public.product_intel_own_variants", 1
    )[1].split(");", 1)[0]
    assert "brand_key TEXT" in block
    assert "ON public.product_intel_own_variants (brand_key)" in sql


def test_claim_function_is_separate_from_the_existing_worker():
    sql = _statements("migration_033_product_intel_scans.sql")
    assert "claim_next_product_intel_job" in sql
    assert "claim_next_scraper_run" not in sql
    assert "FROM public.product_intel_scan_jobs" in sql
    assert "GRANT EXECUTE ON FUNCTION public.claim_next_product_intel_job(TEXT) TO service_role" in sql


def test_domain_lock_is_a_partial_unique_index_on_the_new_queue():
    sql = _read("migration_033_product_intel_scans.sql")
    assert "uq_product_intel_scan_jobs_active_store" in sql
    assert "WHERE status IN ('queued', 'running')" in sql


def test_reviewer_is_a_user_id_not_an_email_column():
    sql = _read("migration_036_product_intel_matching.sql")
    assert "reviewer_id UUID NOT NULL" in sql
    assert "reviewer_email" not in sql
    assert "reviewer_name" not in sql


def test_no_global_worker_deadline_or_idle_exit_setting_is_added():
    for name in MIGRATIONS:
        sql = _read(name)
        assert "WORKER_SCRAPER_HARD_TIMEOUT_SEC" not in sql
        assert "WORKER_IDLE_EXIT_SEC" not in sql

"""Migration 072: purge_competitor_data on a REAL Postgres (disposable DSN only).

Skipped unless TEST_POSTGRES_DSN points at a throwaway database that already has the
full schema (supabase_schema.sql + every migration). It never touches any other DB.
"""

from __future__ import annotations

import os
import uuid

import psycopg2
import pytest

pytestmark = pytest.mark.skipif(
    not os.getenv("TEST_POSTGRES_DSN"), reason="requires disposable TEST_POSTGRES_DSN"
)


@pytest.fixture()
def cur():
    conn = psycopg2.connect(os.environ["TEST_POSTGRES_DSN"])
    conn.autocommit = False
    c = conn.cursor()
    yield c
    conn.rollback()  # every test runs inside one transaction that is never committed
    conn.close()


def _uid() -> str:
    return str(uuid.uuid4())


def _seed_brand(c, name: str, domain: str, *, own: bool = False) -> dict:
    ids: dict = {"name": name, "domain": domain}
    for platform in ("instagram", "tiktok"):
        c.execute(
            "INSERT INTO competitors (name, platform, handle, website_domain, is_own) "
            "VALUES (%s,%s,%s,%s,%s) RETURNING id",
            (name, platform, f"{name.lower()}_{platform}", domain, own),
        )
        cid = c.fetchone()[0]
        ids[platform] = cid
        c.execute(
            "INSERT INTO competitor_profile_snapshots (competitor_id, platform, capture_id, followers) "
            "VALUES (%s,%s,%s,10)",
            (cid, platform, _uid()),
        )
    post_id = f"post-{name}-{_uid()[:6]}"
    c.execute(
        "INSERT INTO competitor_posts (id, competitor_name, platform, post_url) VALUES (%s,%s,'instagram','u')",
        (post_id, name),
    )
    c.execute("INSERT INTO post_watchlist (post_id) VALUES (%s)", (post_id,))
    c.execute("INSERT INTO post_growth_hidden (post_id) VALUES (%s)", (post_id,))
    c.execute(
        "INSERT INTO post_metric_snapshots (post_id, competitor_name, platform, capture_id) "
        "VALUES (%s,%s,'instagram',%s)",
        (post_id, name, _uid()),
    ) if _has_columns(c, "post_metric_snapshots", ("capture_id",)) else None
    c.execute(
        "INSERT INTO competitor_ads (competitor_name, platform, source) VALUES (%s,'meta','meta_ad_library') RETURNING id",
        (name,),
    )
    ad_id = c.fetchone()[0]
    c.execute(
        "INSERT INTO competitor_ad_snapshots (ad_id, capture_id) VALUES (%s,%s)", (ad_id, _uid())
    )
    c.execute("INSERT INTO scraper_runs (platform, run_type) VALUES ('instagram','test') RETURNING id")
    run_id = c.fetchone()[0]
    c.execute(
        "INSERT INTO competitor_account_snapshots (scraper_run_id, platform, competitor_name) VALUES (%s,'instagram',%s)",
        (run_id, name),
    )
    c.execute(
        "INSERT INTO kpi_manual_metrics (platform, account, metric, period_start, period_end, value) "
        "VALUES ('instagram',%s,'views','2026-01-01','2026-01-31',5)",
        (name,),
    )
    return ids


def _has_columns(c, table: str, cols: tuple[str, ...]) -> bool:
    c.execute(
        "SELECT count(*) FROM information_schema.columns WHERE table_schema='public' "
        "AND table_name=%s AND column_name = ANY(%s)",
        (table, list(cols)),
    )
    return c.fetchone()[0] == len(cols)


def _seed_store(c, domain: str, *, own: bool = False) -> str:
    c.execute(
        "INSERT INTO product_intel_stores (domain, display_name, is_own, platform, extraction_route, base_url) "
        "VALUES (%s,%s,%s,'shopify','shopify_feed',%s) RETURNING id",
        (domain, domain, own, f"https://{domain}"),
    )
    return c.fetchone()[0]


def _seed_pi_rows(c, store_id: str, own_variant_id: str, scan_id: str) -> None:
    c.execute(
        "INSERT INTO product_intel_store_scans (scan_id, store_id, scope) VALUES (%s,%s,'full_catalogue')",
        (scan_id, store_id),
    )
    c.execute(
        "INSERT INTO product_intel_scan_jobs (scan_id, store_id, mode, scope, status) "
        "VALUES (%s,%s,'full_catalogue','full_catalogue','complete')",
        (scan_id, store_id),
    )
    c.execute(
        "INSERT INTO product_intel_offers (store_id, external_product_id, extraction_route, source_url, title) "
        "VALUES (%s,'p1','shopify_feed','https://x/p1','Thing') RETURNING id",
        (store_id,),
    )
    offer_id = c.fetchone()[0]
    c.execute(
        "INSERT INTO product_intel_matches (store_id, offer_id, own_variant_id, confidence, reason, evidence_hash) "
        "VALUES (%s,%s,%s,'confirmed','barcode','h') RETURNING id",
        (store_id, offer_id, own_variant_id),
    )
    c.execute(
        "INSERT INTO product_intel_events (store_id, offer_id, entity_type, event_type, observed_at) "
        "VALUES (%s,%s,'offer','price_increase', now())",
        (store_id, offer_id),
    )


def _count(c, sql: str, *params) -> int:
    c.execute(sql, params)
    return c.fetchone()[0]


def _seed_world(c):
    alpha = _seed_brand(c, "Alpha Co", "alpha.lk")
    beta = _seed_brand(c, "Beta Co", "beta.lk")
    own_store = _seed_store(c, "own.lk", own=True)
    alpha_store = _seed_store(c, "alpha.lk")
    beta_store = _seed_store(c, "beta.lk")
    c.execute("INSERT INTO product_intel_scans (mode, scope) VALUES ('full_catalogue','full_catalogue') RETURNING id")
    scan_id = c.fetchone()[0]
    c.execute(
        "INSERT INTO product_intel_own_products (store_id, external_product_id, source_url, title) "
        "VALUES (%s,'o1','https://own/o1','Own thing') RETURNING id",
        (own_store,),
    )
    own_product = c.fetchone()[0]
    c.execute(
        "INSERT INTO product_intel_own_variants (own_product_id, external_variant_id, source_url) "
        "VALUES (%s,'v1','https://own/o1') RETURNING id",
        (own_product,),
    )
    own_variant = c.fetchone()[0]
    for store in (alpha_store, beta_store):
        _seed_pi_rows(c, store, own_variant, scan_id)
    return alpha, beta, own_store, alpha_store, beta_store


def test_purge_removes_one_brand_everywhere_and_leaves_the_other_untouched(cur):
    _seed_world(cur)
    cur.execute("SELECT purge_competitor_data(%s, %s)", ("Alpha Co", ["alpha.lk"]))
    counts = cur.fetchone()[0]
    assert counts["competitor_rows"] == 2
    assert counts["stores"] == 1
    assert counts["posts"] == 1

    gone = {
        "competitors": "SELECT count(*) FROM competitors WHERE name='Alpha Co'",
        "profile_snapshots": "SELECT count(*) FROM competitor_profile_snapshots s JOIN competitors c ON c.id=s.competitor_id WHERE c.name='Alpha Co'",
        "posts": "SELECT count(*) FROM competitor_posts WHERE competitor_name='Alpha Co'",
        "watchlist": "SELECT count(*) FROM post_watchlist w JOIN competitor_posts p ON p.id=w.post_id WHERE p.competitor_name='Alpha Co'",
        "ads": "SELECT count(*) FROM competitor_ads WHERE competitor_name='Alpha Co'",
        "account_snapshots": "SELECT count(*) FROM competitor_account_snapshots WHERE competitor_name='Alpha Co'",
        "kpi": "SELECT count(*) FROM kpi_manual_metrics WHERE account='Alpha Co'",
        "store": "SELECT count(*) FROM product_intel_stores WHERE domain='alpha.lk'",
        "offers": "SELECT count(*) FROM product_intel_offers o WHERE o.external_product_id='p1' AND o.store_id NOT IN (SELECT id FROM product_intel_stores)",
    }
    for label, sql in gone.items():
        assert _count(cur, sql) == 0, label

    kept = {
        "competitors": ("SELECT count(*) FROM competitors WHERE name='Beta Co'", 2),
        "posts": ("SELECT count(*) FROM competitor_posts WHERE competitor_name='Beta Co'", 1),
        "ads": ("SELECT count(*) FROM competitor_ads WHERE competitor_name='Beta Co'", 1),
        "account_snapshots": ("SELECT count(*) FROM competitor_account_snapshots WHERE competitor_name='Beta Co'", 1),
        "kpi": ("SELECT count(*) FROM kpi_manual_metrics WHERE account='Beta Co'", 1),
        "stores": ("SELECT count(*) FROM product_intel_stores WHERE domain IN ('beta.lk','own.lk')", 2),
        "beta_offers": ("SELECT count(*) FROM product_intel_offers o JOIN product_intel_stores s ON s.id=o.store_id WHERE s.domain='beta.lk'", 1),
        "beta_matches": ("SELECT count(*) FROM product_intel_matches m JOIN product_intel_stores s ON s.id=m.store_id WHERE s.domain='beta.lk'", 1),
        "own_products": ("SELECT count(*) FROM product_intel_own_products", 1),
    }
    for label, (sql, expected) in kept.items():
        assert _count(cur, sql) == expected, label


def test_purge_is_idempotent(cur):
    _seed_world(cur)
    cur.execute("SELECT purge_competitor_data('Alpha Co', ARRAY['alpha.lk'])")
    cur.execute("SELECT purge_competitor_data('Alpha Co', ARRAY['alpha.lk'])")
    counts = cur.fetchone()[0]
    assert counts["competitor_rows"] == 0 and counts["posts"] == 0 and "stores" not in counts


def test_purge_refuses_an_own_brand_and_deletes_nothing(cur):
    _seed_brand(cur, "Mine", "mine.lk", own=True)
    cur.execute("SAVEPOINT s")
    with pytest.raises(psycopg2.Error):
        cur.execute("SELECT purge_competitor_data('Mine', ARRAY['mine.lk'])")
    cur.execute("ROLLBACK TO SAVEPOINT s")
    assert _count(cur, "SELECT count(*) FROM competitors WHERE name='Mine'") == 2
    assert _count(cur, "SELECT count(*) FROM competitor_posts WHERE competitor_name='Mine'") == 1


def test_purge_never_removes_the_own_store_even_if_its_domain_is_passed(cur):
    _seed_world(cur)
    cur.execute("SELECT purge_competitor_data('Alpha Co', ARRAY['own.lk','alpha.lk'])")
    assert _count(cur, "SELECT count(*) FROM product_intel_stores WHERE domain='own.lk'") == 1


def test_purge_bumps_the_product_intel_epoch_only_when_a_store_was_removed(cur):
    _seed_world(cur)
    cur.execute("SELECT epoch FROM product_intel_data_epoch WHERE id=1")
    before = cur.fetchone()[0]
    cur.execute("SELECT purge_competitor_data('Alpha Co', ARRAY['alpha.lk'])")
    cur.execute("SELECT epoch FROM product_intel_data_epoch WHERE id=1")
    assert cur.fetchone()[0] == before + 1


def test_new_columns_default_so_existing_rows_behave_as_before(cur):
    _seed_brand(cur, "Gamma", "gamma.lk")
    cur.execute("SELECT is_direct, show_social, show_ads, show_product_intel FROM competitors WHERE name='Gamma' LIMIT 1")
    assert cur.fetchone() == (True, True, True, True)

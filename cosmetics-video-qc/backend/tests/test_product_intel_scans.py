from __future__ import annotations

from product_intel.scans import (
    counts_as_successful_full_scan,
    derive_scan_status,
    compute_store_status,
    normalise_scope,
)


def test_shopify_complete_requires_an_ended_pagination():
    assert (
        compute_store_status(
            "shopify_feed",
            ended=True,
            pages_attempted=5,
            pages_read=5,
            records_read=1239,
        )
        == "complete"
    )
    assert (
        compute_store_status(
            "shopify_feed",
            ended=False,
            pages_attempted=5,
            pages_read=5,
            records_read=1239,
        )
        == "partial"
    )


def test_shopify_stop_is_partial_and_block_is_blocked():
    assert compute_store_status("shopify_feed", stopped=True, ended=False) == "partial"
    assert compute_store_status("shopify_feed", blocked=True) == "blocked"


def test_woocommerce_complete_requires_the_x_wp_total_equality():
    assert (
        compute_store_status(
            "woo_store_api",
            ended=True,
            expected_records=100,
            records_read=100,
        )
        == "complete"
    )
    assert (
        compute_store_status(
            "woo_store_api",
            ended=True,
            expected_records=100,
            records_read=99,
        )
        == "partial"
    )
    assert (
        compute_store_status(
            "woo_store_api",
            ended=True,
            expected_records=100,
            records_read=100,
            variation_errors=1,
        )
        == "partial"
    )
    assert compute_store_status("woo_store_api", ended=True, expected_records=None) == "partial"


def test_custom_complete_requires_every_url_and_95_percent_prices():
    assert (
        compute_store_status(
            "custom_jsonld",
            ended=True,
            pages_attempted=100,
            pages_read=100,
            expected_records=100,
            price_parse_rate=95.0,
        )
        == "complete"
    )
    assert (
        compute_store_status(
            "custom_jsonld",
            ended=True,
            pages_attempted=100,
            pages_read=100,
            expected_records=100,
            price_parse_rate=94.99,
        )
        == "partial"
    )
    assert (
        compute_store_status(
            "custom_jsonld",
            ended=True,
            pages_attempted=99,
            pages_read=99,
            expected_records=100,
            price_parse_rate=100.0,
        )
        == "partial"
    )


def test_only_complete_full_catalogue_counts_as_a_successful_full_scan():
    assert counts_as_successful_full_scan("complete", "full_catalogue") is True
    assert counts_as_successful_full_scan("complete", "brand_scoped") is False
    assert counts_as_successful_full_scan("complete", "tracked") is False
    assert counts_as_successful_full_scan("partial", "full_catalogue") is False


def test_parent_status_rolls_up_store_statuses():
    assert derive_scan_status(["complete", "complete"]) == "complete"
    assert derive_scan_status(["complete", "partial"]) == "partial"
    assert derive_scan_status(["failed", "blocked"]) == "failed"
    assert derive_scan_status(["partial"], stop_requested=True) == "stopped"
    assert derive_scan_status(["queued", "complete"]) == "running"
    assert derive_scan_status([]) == "failed"


def test_unknown_scope_falls_back_to_full():
    assert normalise_scope("FULL_CATALOGUE") == "full_catalogue"
    assert normalise_scope("brand_scoped") == "brand_scoped"
    assert normalise_scope("nonsense") == "full_catalogue"
    assert normalise_scope(None) == "full_catalogue"

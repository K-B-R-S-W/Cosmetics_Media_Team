"""The worker's read-column contract.

WHY

  The Product Intel worker read `select=*` from offers, own variants, own
  products and matches on every store scan. `product_intel_matches.evidence` is
  the largest column in the schema (48 MB of the 67 MB the rejected rows hold),
  so every scan shipped it over the wire whether or not the matcher needed it.

  Replacing `*` with a column list is only safe if the list is a SUPERSET of what
  the code actually reads. These tests derive the required fields from the code
  itself, so a future field the matcher starts reading fails here rather than
  silently arriving as None in production.

TESTS

  1. every column the repository declares exists in the migration that created
     the table, so a typo is caught statically;
  2. the matching path reads only declared columns — proved by running the real
     matcher and rule engine over rows containing exactly the declared columns
     and asserting the decisions equal those from full rows;
  3. the change-event builder does the same.
"""

from __future__ import annotations

import inspect

from product_intel import events, matching, repository as repo


def test_every_declared_column_is_a_real_column_of_its_table():
    """A misspelt column in the select list would be a runtime 400.

    The column names are checked against the migrations that create AND alter the
    tables, read from disk, so this needs no database. `image_url` is added by
    048, which is why every migration touching these tables is read rather than
    just the create statements.
    """
    import re
    from pathlib import Path

    db_dir = Path(__file__).resolve().parents[1] / "db"
    schema = ""
    for name in (
        "migration_034_product_intel_catalog.sql",
        "migration_036_product_intel_matching.sql",
        "migration_044_product_intel_system_decisions.sql",
        "migration_045_product_intel_reason_check.sql",
        "migration_048_product_intel_images.sql",
        "migration_074_product_intel_offer_status.sql",
    ):
        path = db_dir / name
        assert path.exists(), f"missing migration {name}"
        schema += path.read_text(encoding="utf-8")

    # A column is declared either by a CREATE TABLE body or by an ALTER ... ADD.
    declared = set(re.findall(r"^\s*([a-z_]+)\s+[A-Z]", schema, flags=re.MULTILINE))
    declared |= set(
        re.findall(r"ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?([a-z_]+)", schema, flags=re.IGNORECASE)
    )

    for label, value in (
        ("OFFER_MATCH_COLUMNS", repo.OFFER_MATCH_COLUMNS),
        ("OWN_VARIANT_MATCH_COLUMNS", repo.OWN_VARIANT_MATCH_COLUMNS),
        ("OWN_PRODUCT_COLUMNS", repo.OWN_PRODUCT_COLUMNS),
        ("MATCH_KEY_COLUMNS", repo.MATCH_KEY_COLUMNS),
        ("MATCH_RULE_COLUMNS", repo.MATCH_RULE_COLUMNS),
    ):
        columns = [piece.strip() for piece in value.split(",") if piece.strip()]
        assert columns, f"{label} must not be empty"
        unknown = sorted(set(columns) - declared)
        assert not unknown, f"{label} names columns no migration declares: {unknown}"


def test_the_rule_columns_are_the_key_columns_plus_evidence():
    """`evidence` is the ONLY difference, so the two shapes cannot drift apart."""
    key = {piece.strip() for piece in repo.MATCH_KEY_COLUMNS.split(",")}
    rule = {piece.strip() for piece in repo.MATCH_RULE_COLUMNS.split(",")}
    assert rule - key == {"evidence"}
    assert not key - rule


def _full_offer(**overrides):
    row = {
        "id": "offer-1",
        "store_id": "store-1",
        "external_product_id": "ext-1",
        "variant_key": "v-1",
        "title": "CeraVe Moisturising Cream 454g",
        "brand_key": "cerave",
        "brand_raw": "CeraVe",
        "product_type": "Cream",
        "gtin": "3337875597394",
        "manufacturer_code": "MC-1",
        "variant_text": None,
        "size_text": "454g",
        "size_value": 454,
        "size_unit": "g",
        "country_edition": "France",
        "source_url": "https://example.test/p",
        "stock_state": "in_stock",
        "regular_price_text": "5000",
        "sale_price_text": None,
        "original_price_text": None,
        "currency": "LKR",
        "price_lkr": 5000,
        "compare_at_lkr": None,
        "effective_price_lkr": 5000,
        "observed_at": "2026-12-01T00:00:00Z",
        "removed_at": None,
        "missing_full_scans": 0,
        "first_missing_scan_id": None,
        "first_seen_scan_id": "scan-1",
        "last_seen_scan_id": "scan-1",
        "extraction_route": "shopify",
        "image_url": "https://example.test/i.jpg",
    }
    row.update(overrides)
    return row


def _full_variant(**overrides):
    row = {
        "id": "variant-1",
        "own_product_id": "product-1",
        "external_variant_id": "ev-1",
        "sku": "SKU-1",
        "barcode": "3337875597394",
        "gtin": "3337875597394",
        "manufacturer_code": None,
        "brand_key": "cerave",
        "title": "CeraVe Moisturising Cream 454g",
        "options": {},
        "size_text": "454g",
        "size_value": 454,
        "size_unit": "g",
        "country_edition": None,
        "regular_price_text": "6000",
        "sale_price_text": None,
        "currency": "LKR",
        "price_lkr": 6000,
        "compare_at_lkr": None,
        "effective_price_lkr": 6000,
        "stock_state": "in_stock",
        "stock_source": "jsonld",
        "source_url": "https://ours.test/p",
        "image_url": None,
        "observed_at": "2026-12-01T00:00:00Z",
        "manual_exclusion_reason": None,
    }
    row.update(overrides)
    return row


def _project(row, columns: str) -> dict:
    """The row as PostgREST would return it for one select list."""
    wanted = {piece.strip() for piece in columns.split(",")}
    return {key: value for key, value in row.items() if key in wanted}


def test_the_matcher_decides_identically_from_the_declared_columns():
    """Run the REAL matcher over full rows and projected rows; compare."""
    own_full = _full_variant()
    offer_full = _full_offer()

    own_proj = _project(own_full, repo.OWN_VARIANT_MATCH_COLUMNS)
    offer_proj = _project(offer_full, repo.OFFER_MATCH_COLUMNS)

    full = matching.build_candidate(own_full, offer_full)
    projected = matching.build_candidate(own_proj, offer_proj)
    assert projected is not None, "the pair must still be a candidate"
    assert projected["state"] == full["state"]
    assert projected["confidence"] == full["confidence"]
    assert projected["reason"] == full["reason"]
    assert projected["evidence_hash"] == full["evidence_hash"]


def test_the_matcher_generates_the_same_candidates_from_declared_columns():
    own_rows = [_full_variant(), _full_variant(id="variant-2", title="Cerave SA Cleanser 236ml", size_value=236, barcode=None, gtin=None)]
    offer_rows = [
        _full_offer(),
        _full_offer(id="offer-2", external_product_id="ext-2", title="CeraVe SA Cleanser 236ml", size_value=236, size_text="236ml", gtin=None, barcode=None),
    ]

    full = matching.generate_candidates(own_rows, offer_rows)
    projected = matching.generate_candidates(
        [_project(row, repo.OWN_VARIANT_MATCH_COLUMNS) for row in own_rows],
        [_project(row, repo.OFFER_MATCH_COLUMNS) for row in offer_rows],
    )
    assert [matching.candidate_key(row) for row in projected] == [
        matching.candidate_key(row) for row in full
    ]
    assert [row["evidence_hash"] for row in projected] == [
        row["evidence_hash"] for row in full
    ]


def test_the_change_event_builder_sees_the_same_values_from_declared_columns():
    from product_intel.models import ExtractionResult

    previous = [_project(_full_offer(effective_price_lkr=6000, price_lkr=6000), repo.OFFER_MATCH_COLUMNS)]
    current = [
        _project(
            _full_offer(effective_price_lkr=5000, price_lkr=5000, stock_state="out_of_stock"),
            repo.OFFER_MATCH_COLUMNS,
        )
    ]

    built = events.build_change_events(
        previous,
        current,
        store_id="store-1",
        scan_id="scan-2",
        result=ExtractionResult(
            store_domain="a.test",
            route="shopify",
            status="complete",
            scope="full_catalogue",
        ),
        baseline_exists=True,
        observed_at="2026-12-01T00:00:00Z",
    )
    kinds = {event["event_type"] for event in built["events"]}
    # A price drop and a sold-out transition, both derived from declared columns.
    assert "price_decrease" in kinds
    assert "sold_out" in kinds

    # And the same events from the FULL rows: the projection changed nothing.
    full = events.build_change_events(
        [_full_offer(effective_price_lkr=6000, price_lkr=6000)],
        [_full_offer(effective_price_lkr=5000, price_lkr=5000, stock_state="out_of_stock")],
        store_id="store-1",
        scan_id="scan-2",
        result=ExtractionResult(
            store_domain="a.test",
            route="shopify",
            status="complete",
            scope="full_catalogue",
        ),
        baseline_exists=True,
        observed_at="2026-12-01T00:00:00Z",
    )
    assert {event["event_type"] for event in full["events"]} == kinds
    assert [event["change_lkr"] for event in built["events"]] == [
        event["change_lkr"] for event in full["events"]
    ]


def test_the_own_product_columns_cover_what_the_worker_persists():
    """`_persist_own_catalogue` reads these from an existing product row."""
    from product_intel import worker

    source = inspect.getsource(worker._persist_own_catalogue)
    declared = {piece.strip() for piece in repo.OWN_PRODUCT_COLUMNS.split(",")}
    # Every `existing_product.get("x")` must be declared.
    import re

    for field in re.findall(r"existing_product\.get\(\"([a-z_]+)\"\)", source):
        assert field in declared, f"{field} is read but not selected"

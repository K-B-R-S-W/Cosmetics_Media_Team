"""CHECKPOINT 15 — the two write-path bugs the full scan exposed.

Both defects only appear when a store scan produces a NEW match, which is why the
test suite never caught them: the fixtures all start from an empty match table, and
the unit tests stub the repository. The scan read 2,591 watsans records and still
failed, so these are pinned here.

  1. `product_intel_matches.created_at` is NOT NULL with no database default, and
     the candidate builder never set it -> 23502 on every new match.
  2. `product_intel_review_decisions.match_id` is a foreign key to the match row, and
     the audit was written BEFORE the match existed -> 23503 on every store whose rule
     pass produced a system decision.

The fake below enforces BOTH constraints, so it fails the same way the database did.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from product_intel import matching_service  # noqa: E402
from product_intel import repository as repo  # noqa: E402


class ConstraintError(Exception):
    """Stands in for a PostgREST error dict with a SQLSTATE code."""

    def __init__(self, message: str):
        super().__init__(message)


class FakeMatchDB:
    """A Supabase stand-in that enforces the real constraints on these two tables."""

    def __init__(self):
        self.matches: dict[str, dict] = {}
        self.decisions: list[dict] = []
        self.failures: list[str] = []

    # -- the shape repository.bulk_upsert drives ----------------------------
    def table(self, name):
        return _Table(self, name)


class _Query:
    def __init__(self, db: FakeMatchDB, name: str):
        self.db = db
        self.name = name
        self._payload = None
        self._filters: list[tuple[str, object]] = []
        self._on_conflict = None

    def upsert(self, rows, on_conflict=None, **_kwargs):
        self._payload = list(rows) if isinstance(rows, list) else [rows]
        self._on_conflict = on_conflict
        return self

    def insert(self, rows):
        self._payload = list(rows) if isinstance(rows, list) else [rows]
        return self

    def select(self, *_args, **_kwargs):
        return self

    def eq(self, column, value):
        self._filters.append((column, value))
        return self

    def order(self, *_args, **_kwargs):
        return self

    def range(self, *_args, **_kwargs):
        return self

    def limit(self, *_args, **_kwargs):
        return self

    def in_(self, column, values):
        self._filters.append((column, list(values)))
        return self

    def execute(self):
        if self.name == "product_intel_matches":
            if self._payload is not None:
                return self._write_matches()
            return self._read_matches()
        if self.name == "product_intel_review_decisions":
            if self._payload is not None:
                return self._write_decisions()
            return _Result(self.db.decisions)
        if self.name == "product_intel_stores":
            return _Result([])
        return _Result([])

    def _read_matches(self):
        rows = list(self.db.matches.values())
        for column, value in self._filters:
            if isinstance(value, list):
                rows = [row for row in rows if row.get(column) in value]
            else:
                rows = [row for row in rows if row.get(column) == value]
        return _Result(rows)

    # -- constraint enforcement --------------------------------------------
    # The real table constrains these beyond NOT NULL, and the candidate builder
    # satisfied none of it. Each was found by a full scan, one store at a time:
    #   created_at  23502  watsans.lk
    #   updated_at  23502  blushme.lk
    #   reason      23502  libertystore.lk
    #   confidence  23514  libertystore.lk (an invented value failed the CHECK)
    # So the fake enforces both columns' exact allowed sets.
    REQUIRED = ("created_at", "updated_at", "reason", "confidence")
    # Copied from the live constraints (pg_get_constraintdef).
    CONFIDENCE_ALLOWED = {
        "barcode_verified",
        "confirmed",
        "manufacturer_code",
        "name_strong",
        "name_medium",
        "name_weak",
        "barcode_conflict",
    }
    REASON_ALLOWED = {
        "medium_name",
        "weak_name",
        "barcode_conflict",
        "size_ambiguous",
        "edition_unverified",
        "re_review",
        "strong_name",
        "barcode",
        "manufacturer_code",
    }

    def _write_matches(self):
        for row in self._payload:
            for column in self.REQUIRED:
                if not row.get(column):
                    self.db.failures.append(f"matches_missing_{column}")
                    raise ConstraintError(
                        f'null value in column "{column}" of relation '
                        '"product_intel_matches" violates not-null constraint'
                    )
            if row["confidence"] not in self.CONFIDENCE_ALLOWED:
                self.db.failures.append("matches_bad_confidence")
                raise ConstraintError(
                    'new row for relation "product_intel_matches" violates check '
                    'constraint "product_intel_matches_confidence_check"'
                )
            if row["reason"] not in self.REASON_ALLOWED:
                self.db.failures.append("matches_bad_reason")
                raise ConstraintError(
                    'new row for relation "product_intel_matches" violates check '
                    'constraint "product_intel_matches_reason_check"'
                )
            self.db.matches[str(row["id"])] = {**self.db.matches.get(str(row["id"]), {}), **row}
        return _Result(list(self._payload))

    def _write_decisions(self):
        for row in self._payload:
            match_id = str(row.get("match_id") or "")
            # 23503: the audit's match_id must already exist.
            if match_id not in self.db.matches:
                self.db.failures.append("decision_before_match")
                raise ConstraintError(
                    'insert or update on table "product_intel_review_decisions" '
                    'violates foreign key constraint '
                    '"product_intel_review_decisions_match_id_fkey"'
                )
            self.db.decisions.append(row)
        return _Result(list(self._payload))


class _Table:
    def __init__(self, db: FakeMatchDB, name: str):
        self.db = db
        self.name = name

    def upsert(self, rows, on_conflict=None, **_kwargs):
        return _Query(self.db, self.name).upsert(rows, on_conflict=on_conflict)

    def insert(self, rows):
        return _Query(self.db, self.name).insert(rows)

    def select(self, *args, **kwargs):
        return _Query(self.db, self.name).select(*args, **kwargs)


class _Result:
    def __init__(self, data):
        self.data = data
        self.error = None
        self.count = len(data)


@pytest.fixture()
def fake_db(monkeypatch):
    """Route the repository's client at the constraint-enforcing fake.

    `_client` is the one seam every repository write goes through, so patching it
    exercises the real bulk helpers and the real ordering.
    """
    db = FakeMatchDB()
    monkeypatch.setattr(repo, "_client", lambda _db=None: db)
    return db


def _variant(variant_id: str, title: str):
    return {
        "id": variant_id,
        "own_product_id": f"product-{variant_id}",
        "title": title,
        "brand_key": "cerave",
        "effective_price_lkr": 1000,
        "size_value": 454,
        "size_unit": "g",
        "size_text": "454g",
        "stock_state": "in_stock",
    }


def _offer(offer_id: str, store_id: str, title: str, price: int):
    return {
        "id": offer_id,
        "store_id": store_id,
        "title": title,
        "brand_key": "cerave",
        "effective_price_lkr": price,
        "size_value": 454,
        "size_unit": "g",
        "size_text": "454g",
        "stock_state": "in_stock",
        "extraction_route": "shopify_feed",
        "source_url": f"https://example.test/{offer_id}",
    }


def test_a_new_match_is_written_with_created_at(fake_db):
    """23502: every new match must carry created_at, because the column has no default."""
    matching_service.build_and_persist(
        [_variant("v1", "CeraVe Moisturising Cream 454g")],
        [_offer("o1", "s1", "CeraVe Moisturising Cream 454g", 900)],
        scan_id="scan-1",
        db=object(),
    )
    assert fake_db.matches, "a match should have been written"
    for row in fake_db.matches.values():
        assert row.get("created_at"), f"created_at missing on {row.get('id')}"
        # `updated_at` is the same bug one store later; both are required.
        assert row.get("updated_at"), f"updated_at missing on {row.get('id')}"


def test_the_audit_is_written_AFTER_the_match_that_it_references(fake_db):
    """23503: the audit's match_id must exist first.

    The previous order wrote the audit before the match, so every store whose rule
    pass produced a system decision failed with a foreign key violation.
    """
    matching_service.build_and_persist(
        [_variant("v1", "CeraVe Moisturising Cream 454g")],
        [_offer("o1", "s1", "CeraVe Moisturising Cream 454g", 900)],
        scan_id="scan-1",
        db=object(),
    )
    assert "decision_before_match" not in fake_db.failures
    # Whatever was audited points at a match that is present.
    for decision in fake_db.decisions:
        assert str(decision["match_id"]) in fake_db.matches


def test_an_existing_match_keeps_its_original_created_at(fake_db):
    """A re-scan must not restamp a row that already exists."""
    existing_id = "11111111-1111-1111-1111-111111111111"
    fake_db.matches[existing_id] = {
        "id": existing_id,
        "own_variant_id": "v1",
        "store_id": "s1",
        "offer_id": "o1",
        "state": "accepted",
        "confidence": "confirmed",
        "evidence_hash": "different-hash",
        "created_at": "2026-01-01T00:00:00+00:00",
        "first_seen_scan_id": "old-scan",
    }
    matching_service.build_and_persist(
        [_variant("v1", "CeraVe Moisturising Cream 454g")],
        [_offer("o1", "s1", "CeraVe Moisturising Cream 454g", 900)],
        scan_id="scan-2",
        db=object(),
        existing_matches=list(fake_db.matches.values()),
    )
    assert fake_db.matches[existing_id]["created_at"] == "2026-01-01T00:00:00+00:00"

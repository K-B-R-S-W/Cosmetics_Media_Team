"""Per-category competitor scoping."""

from __future__ import annotations

from unittest.mock import MagicMock

import pytest

from product_intel import store_scope

SETTING = {"categories": [
    {"label": "Creatine", "keywords": ["creatine"], "domains": ["gym.lk"]},
    {"label": "Collagen", "keywords": ["collagen"], "domains": ["beauty.lk", "www.mixed.lk"]},
    {"label": "Fish oil", "keywords": ["fish oil", "omega 3"], "domains": ["mixed.lk"]},
]}


def _db(value):
    db = MagicMock()
    rows = [] if value is None else [{"value": value}]
    db.table.return_value.select.return_value.eq.return_value.limit.return_value.execute.return_value.data = rows
    return db


def _titles(domain, value=SETTING):
    rows = [{"title": t} for t in ["Creatine Monohydrate 250g", "Marine Collagen", "Omega-3 1000mg", "Magnesium"]]
    return [r["title"] for r in store_scope.own_variants_for_store(rows, domain, db=_db(value))]


@pytest.mark.parametrize("domain,expected", [
    ("gym.lk", ["Creatine Monohydrate 250g", "Magnesium"]),
    ("beauty.lk", ["Marine Collagen", "Magnesium"]),
    ("www.mixed.lk", ["Marine Collagen", "Omega-3 1000mg", "Magnesium"]),
    ("unlisted.lk", ["Creatine Monohydrate 250g", "Marine Collagen", "Omega-3 1000mg", "Magnesium"]),
])
def test_a_store_is_compared_on_its_categories_and_on_uncategorised_products(domain, expected):
    assert _titles(domain) == expected


@pytest.mark.parametrize("value", [None, {}, {"categories": []}, {"categories": "bad"}])
def test_without_a_setting_nothing_is_filtered(value):
    assert len(_titles("gym.lk", value)) == 4


def test_a_database_error_filters_nothing():
    db = MagicMock()
    db.table.side_effect = RuntimeError("down")
    rows = [{"title": "Marine Collagen"}]
    assert store_scope.own_variants_for_store(rows, "gym.lk", db=db) == rows

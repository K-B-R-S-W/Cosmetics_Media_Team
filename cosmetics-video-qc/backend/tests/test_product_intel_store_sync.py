"""Settings competitors -> Product Intel stores: planning rules and the worker-safe wrapper."""

from __future__ import annotations

from product_intel import store_sync
from product_intel.detect import STATUS_NEEDS_SETUP, STATUS_OK, Detection
from product_intel.store_sync import PENDING_NOTE, desired_brands, plan


def _comp(name, domain="a.lk", **kw):
    return {"name": name, "website_domain": domain, "is_active": True, **kw}


def _ok(domain):
    return Detection(domain=domain, status=STATUS_OK, platform="shopify", extraction_route="shopify_feed",
                     base_url=f"https://{domain}", feed_origin=f"https://{domain}", stock_source="feed",
                     brand_source="vendor", notes="Shopify store detected from /products.json.")


def _bad(domain):
    return Detection(domain=domain, status=STATUS_NEEDS_SETUP, notes="Needs setup: no readable sitemap.")


def test_brands_without_a_website_are_skipped_and_rows_combine_most_restrictive():
    rows = [
        _comp("Alpha", "https://www.Alpha.lk/shop", show_product_intel=True),
        _comp("Alpha", None, is_active=False),
        _comp("Beta", None),
        _comp("Gamma", "gamma.lk", is_direct=False),
    ]
    brands = {b["name"]: b for b in desired_brands(rows)}
    assert set(brands) == {"Alpha", "Gamma"}
    assert brands["Alpha"]["domain"] == "alpha.lk"
    # One platform row off does not switch the brand off; every row off does.
    assert brands["Alpha"]["active"] is True
    off = {b["name"]: b for b in desired_brands([_comp("Delta", "d.lk", is_active=False), _comp("Delta", None, is_active=False)])}
    assert off["Delta"]["active"] is False
    assert brands["Gamma"]["direct"] is False


def test_new_domain_is_inserted_with_its_detection():
    result = plan([_comp("Alpha", "alpha.lk")], [], _ok, has_072=True)
    row = result["insert"][0]
    assert row["domain"] == "alpha.lk" and row["platform"] == "shopify"
    assert row["is_enabled"] is True and row["counts_in_analysis"] is True
    assert result["update"] == []


def test_undetectable_new_site_is_added_disabled_with_the_reason():
    row = plan([_comp("Alpha", "alpha.lk")], [], _bad)["insert"][0]
    assert row["is_enabled"] is False and row["notes"].startswith("Needs setup")


def test_switched_off_new_brand_is_added_disabled_even_when_detected():
    row = plan([_comp("Alpha", "alpha.lk", show_product_intel=False)], [], _ok)["insert"][0]
    assert row["is_enabled"] is False


def test_known_store_only_follows_the_switches_and_keeps_its_route():
    store = {"id": "s1", "domain": "alpha.lk", "is_enabled": True, "counts_in_analysis": True,
             "extraction_route": "shopify_feed", "is_own": False, "notes": "hand tuned"}
    result = plan([_comp("Alpha", "alpha.lk", is_direct=False, is_active=False)], [store], _ok)
    patch = result["update"][0]["fields"]
    assert patch == {"counts_in_analysis": False, "is_enabled": False}


def test_an_unchanged_store_produces_no_update_and_unknown_stores_are_left_alone():
    store = {"id": "s1", "domain": "alpha.lk", "is_enabled": True, "counts_in_analysis": True, "extraction_route": "shopify_feed"}
    other = {"id": "s2", "domain": "cosmetics.lk", "is_enabled": True, "counts_in_analysis": True}
    assert plan([_comp("Alpha", "alpha.lk")], [store, other], _ok)["update"] == []


def test_a_generic_store_without_a_prefix_stays_disabled_when_switched_on():
    store = {"id": "s1", "domain": "alpha.lk", "is_enabled": False, "counts_in_analysis": True,
             "extraction_route": "custom_generic", "custom_product_prefix": None}
    assert plan([_comp("Alpha", "alpha.lk")], [store], _ok)["update"] == []


def test_a_pending_store_is_detected_on_the_next_sync():
    store = {"id": "s1", "domain": "alpha.lk", "is_enabled": False, "counts_in_analysis": True,
             "extraction_route": "custom_generic", "notes": PENDING_NOTE}
    patch = plan([_comp("Alpha", "alpha.lk")], [store], _ok)["update"][0]["fields"]
    assert patch["extraction_route"] == "shopify_feed" and patch["is_enabled"] is True


def test_before_migration_072_no_new_columns_are_written():
    row = plan([_comp("Alpha", "alpha.lk")], [], _ok, has_072=False)["insert"][0]
    assert "counts_in_analysis" not in row and "custom_product_prefix" not in row


def test_own_brand_flags_an_existing_store_as_own():
    store = {"id": "s1", "domain": "me.lk", "is_enabled": True, "counts_in_analysis": True, "is_own": False}
    patch = plan([_comp("Me", "me.lk", is_own=True)], [store], None)["update"][0]["fields"]
    assert patch == {"is_own": True}


class _Table:
    def __init__(self, db, name):
        self.db, self.name, self.op, self.payload, self.key = db, name, "select", None, None

    def select(self, *_a):
        return self

    def insert(self, payload):
        self.op, self.payload = "insert", payload
        return self

    def update(self, payload):
        self.op, self.payload = "update", payload
        return self

    def eq(self, _col, value):
        self.key = value
        return self

    def order(self, *_a):
        return self

    def execute(self):
        class R:
            pass

        r = R()
        if self.op == "insert":
            self.db.writes.append(("insert", self.payload))
            r.data = [self.payload]
        elif self.op == "update":
            self.db.writes.append(("update", self.key, self.payload))
            r.data = []
        else:
            r.data = list(self.db.tables.get(self.name, []))
        return r


class _Db:
    def __init__(self, tables):
        self.tables, self.writes = tables, []

    def table(self, name):
        return _Table(self, name)


def test_sync_writes_the_plan_and_dry_run_writes_nothing():
    tables = {"competitors": [_comp("Alpha", "alpha.lk")], "product_intel_stores": []}
    db = _Db(tables)
    dry = store_sync.sync(db=db, detector=_ok, dry_run=True)
    assert dry["inserted"] == ["alpha.lk"] and db.writes == []
    done = store_sync.sync(db=db, detector=_ok)
    assert done["inserted"] == ["alpha.lk"] and db.writes[0][0] == "insert"


def test_sync_quietly_never_raises():
    class Broken:
        def table(self, _name):
            raise RuntimeError("db down")

    assert store_sync.sync_quietly(db=Broken(), detect=False) is None

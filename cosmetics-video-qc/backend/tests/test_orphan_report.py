from db.orphan_report import build_report, find_orphans, stores_without_competitor


def test_orphans_are_names_with_no_competitor_row_case_insensitively():
    report = find_orphans(
        {"competitor_posts": ["Alpha", "alpha ", "Old Brand", "Old Brand", None, ""], "competitor_ads": ["Alpha"]},
        ["ALPHA"],
    )
    assert report == {"competitor_posts": {"Old Brand": 2}}


def test_stores_without_competitor_ignores_own_and_matches_alternate_domains():
    stores = [{"domain": "a.lk"}, {"domain": "b.lk"}, {"domain": "me.lk", "is_own": True}, {"domain": "c.lk"}]
    competitors = [{"website_domain": "https://www.a.lk/shop"}, {"website_domain": None, "alternate_domains": ["b.lk"]}]
    assert stores_without_competitor(stores, competitors) == ["c.lk"]


class _Db:
    """A read-only fake that records every call so the test can prove nothing is written."""

    def __init__(self, tables):
        self.tables, self.calls = tables, []

    def table(self, name):
        db = self
        db.calls.append(name)

        class Q:
            def select(self, *_a):
                return self

            def order(self, *_a):
                return self

            def range(self, start, end):
                self.window = (start, end)
                return self

            def execute(self_inner):
                rows = db.tables.get(name)
                if rows is None:
                    raise RuntimeError("no such table")
                window = getattr(self_inner, "window", None)
                return type("R", (), {"data": rows[window[0]:window[1] + 1] if window else rows})()

            def __getattr__(self, attr):
                if attr in {"insert", "update", "delete", "upsert"}:
                    raise AssertionError(f"orphan report must not call {attr}")
                raise AttributeError(attr)

        return Q()


def test_build_report_pages_through_tables_reads_only_and_tolerates_missing_tables():
    posts = [{"competitor_name": "Alpha"}] * 1500 + [{"competitor_name": "Gone"}] * 3
    db = _Db({"competitors": [{"name": "Alpha"}], "competitor_posts": posts, "product_intel_stores": [{"domain": "x.lk"}]})
    report = build_report(db)
    assert report["orphans"] == {"competitor_posts": {"Gone": 3}}
    assert "competitor_ads" in report["tables_unavailable"]
    assert report["stores_without_competitor"] == ["x.lk"]

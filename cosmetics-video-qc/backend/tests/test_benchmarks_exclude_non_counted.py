"""Benchmarks (prediction pools, timing, context) ignore switched-off and non-direct brands."""

from __future__ import annotations

from competitors.scope import drop_excluded, excluded_social_names
from context.lookup import get_competitor_context
from prediction.retrieval import fetch_comparable_pools


class _Result:
    def __init__(self, data):
        self.data = data


class _Query:
    def __init__(self, db, table):
        self.db, self.table = db, table

    def __getattr__(self, name):
        if name == "execute":
            return lambda: _Result(self.db.rows[self.table])
        return lambda *a, **k: self


class _Db:
    def __init__(self, competitors, posts):
        self.rows = {"competitors": competitors, "competitor_posts": posts, "own_posts": []}

    def table(self, name):
        return _Query(self, name)


COMPETITORS = [
    {"name": "Alpha", "is_active": True, "is_own": False},
    {"name": "Giant", "is_active": True, "is_own": False, "is_direct": False},
    {"name": "Gone", "is_active": True, "is_own": False, "show_social": False},
    {"name": "Off", "is_active": False, "is_own": False},
]


def _post(i, name, views):
    return {"id": str(i), "competitor_name": name, "views": views, "posted_at": "2026-01-01T00:00:00Z",
            "content_type": "product", "product_category": "general", "likes": 1, "shares": 1, "caption": "", "post_date": None}


POSTS = [_post(1, "Alpha", 100), _post(2, "Giant", 9_000_000), _post(3, "Gone", 500), _post(4, "Off", 700), _post(5, "Old alias", 50)]


def test_excluded_names_are_known_brands_not_counted_and_never_an_unknown_alias():
    assert excluded_social_names(_Db(COMPETITORS, [])) == frozenset({"giant", "gone", "off"})


def test_a_broken_scope_excludes_nothing():
    class Broken:
        def table(self, _n):
            raise RuntimeError("down")

    assert excluded_social_names(Broken()) == frozenset()
    assert len(drop_excluded(POSTS, frozenset())) == len(POSTS)


def test_comparable_pool_matches_a_world_without_the_excluded_brands():
    with_all = fetch_comparable_pools("instagram", db=_Db(COMPETITORS, POSTS))
    clean = fetch_comparable_pools("instagram", db=_Db([COMPETITORS[0]], [POSTS[0], POSTS[4]]))
    assert sorted(with_all.competitor_post_views) == sorted(clean.competitor_post_views) == [50, 100]


def test_context_lookup_never_names_a_non_direct_brand_as_top():
    db = _Db(COMPETITORS, POSTS)
    import context.lookup as lookup

    lookup.get_db = lambda: db
    result = get_competitor_context(platform="instagram", limit=5)
    assert result["top_competitor"] != "Giant"
    assert result["top_views"] == 100

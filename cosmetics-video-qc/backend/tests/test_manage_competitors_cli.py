"""P4.4 — competitor CLI: export/import round trip, upsert-only writes."""

import json
from unittest.mock import MagicMock, patch

import pytest

from db import manage_competitors as cli

ROWS = [
    {
        "id": "11111111-1111-1111-1111-111111111111",
        "name": "Spa Ceylon",
        "platform": "instagram",
        "handle": "https://www.instagram.com/spacelyon",
        "is_active": True,
        "facebook_url": None,
    },
    {
        "id": "22222222-2222-2222-2222-222222222222",
        "name": "Spa Ceylon",
        "platform": "tiktok",
        "handle": "https://www.tiktok.com/@spacelyon",
        "is_active": True,
        "facebook_url": None,
    },
    {
        "id": "33333333-3333-3333-3333-333333333333",
        "name": "Spa Ceylon",
        "platform": "facebook",
        "handle": "https://facebook.com/spacelyon",
        "is_active": True,
        "facebook_url": "https://facebook.com/spacelyon",
    },
    {
        "id": "44444444-4444-4444-4444-444444444444",
        "name": "Beauty Harbour",
        "platform": "instagram",
        "handle": "https://www.instagram.com/beautyharbour.lk",
        "is_active": False,
        "facebook_url": None,
    },
]


class FakeDb:
    """Records the write calls; a delete call would fail the test loudly."""

    def __init__(self, rows):
        self.rows = rows
        self.upserts = []
        self.deletes = []

    def table(self, name):
        db = self

        class Table:
            def select(self, *args, **kwargs):
                return self

            def order(self, *args, **kwargs):
                return self

            def execute(self):
                return MagicMock(data=list(db.rows) if name == "competitors" else [])

            def upsert(self, records, **kwargs):
                db.upserts.append((name, records, kwargs))
                return self

            def update(self, values):
                return self

            def eq(self, *args, **kwargs):
                return self

            def delete(self):
                db.deletes.append(name)
                return self

        return Table()


def _run_export(tmp_path, rows):
    db = FakeDb(rows)
    with patch.object(cli, "get_db", return_value=db):
        cli.export_competitors(tmp_path / "competitors.json")
    return json.loads((tmp_path / "competitors.json").read_text(encoding="utf-8"))


def _run_import(tmp_path, payload, existing_rows=()):
    path = tmp_path / "import.json"
    path.write_text(json.dumps(payload), encoding="utf-8")
    db = FakeDb(list(existing_rows))
    with patch.object(cli, "get_db", return_value=db):
        result = cli.import_competitors(path)
    return db, result


def test_export_writes_the_same_json_shape_the_settings_page_exports(tmp_path):
    exported = _run_export(tmp_path, ROWS)

    assert [row["name"] for row in exported] == ["Spa Ceylon", "Beauty Harbour"]
    first = exported[0]
    # P5 STEP 1: the website is exported next to the platform links (additive).
    # P5.2 STEP 1: the optional search keywords are exported too.
    # P6 STEP 1d: the optional YouTube link is exported too (empty by default).
    assert set(first) == {
        "name", "instagram_handle", "tiktok_handle", "facebook_url", "youtube_url",
        "active", "website_domain", "alternate_domains", "search_keywords",
    }
    assert first["youtube_url"] == ""
    assert first["search_keywords"] == []
    assert "id" not in first
    assert first["instagram_handle"] == "https://www.instagram.com/spacelyon"
    assert first["tiktok_handle"] == "https://www.tiktok.com/@spacelyon"
    assert first["facebook_url"] == "https://facebook.com/spacelyon"
    assert exported[1]["active"] == 0



def test_youtube_url_is_saved_as_an_additive_platform_row():
    built = cli.build_records([{
        "name": "Spa Ceylon",
        "youtube_url": "@spacelyon",
        "active": 1,
    }])
    youtube = [row for row in built["records"] if row["platform"] == "youtube"]
    assert len(youtube) == 1
    assert youtube[0]["profile_url"] == "https://www.youtube.com/@spacelyon"
    assert youtube[0]["handle"] == "https://www.youtube.com/@spacelyon"


def test_the_saved_link_is_written_as_profile_url_and_the_handle_is_derived():
    built = cli.build_records([
        {
            "name": "Spa Ceylon",
            "instagram_handle": "https://www.instagram.com/spacelyon/",
            "tiktok_handle": "@spacelyon",
            "facebook_url": "facebook.com/spacelyon",
            "active": 1,
        }
    ])
    by_platform = {record["platform"]: record for record in built["records"]}
    assert by_platform["instagram"]["profile_url"] == "https://www.instagram.com/spacelyon"
    assert by_platform["instagram"]["handle"] == by_platform["instagram"]["profile_url"]
    assert by_platform["tiktok"]["profile_url"] == "https://www.tiktok.com/@spacelyon"
    assert by_platform["facebook"]["profile_url"] == "https://facebook.com/spacelyon"


def test_a_tiktok_link_in_the_instagram_field_is_refused():
    with pytest.raises(ValueError) as excinfo:
        cli.build_records([
            {"name": "Spa Ceylon", "instagram_handle": "https://www.tiktok.com/@spacelyon"}
        ])
    assert "tiktok" in str(excinfo.value).lower()


def test_export_prefers_the_saved_profile_link(tmp_path):
    rows = [dict(ROWS[0], profile_url="https://www.instagram.com/saved.link")]
    exported = _run_export(tmp_path, rows)
    assert exported[0]["instagram_handle"] == "https://www.instagram.com/saved.link"


def test_search_keywords_round_trip_through_export_and_import(tmp_path):
    """P5.2 STEP 1: the optional keywords survive the file and are normalised on import."""
    rows = [dict(ROWS[0], search_keywords=["Glow Booster Facial Kit"])]
    exported = _run_export(tmp_path, rows)
    assert exported[0]["search_keywords"] == ["Glow Booster Facial Kit"]

    db, _result = _run_import(
        tmp_path,
        [{"name": "Spa Ceylon", "instagram_handle": "@spacelyon",
          "search_keywords": "Glow Booster,  lk , glow booster"}],
        existing_rows=ROWS,
    )
    records = next(r for name, r, _k in db.upserts if name == "competitors")
    # "lk" is too short and the duplicate is dropped.
    assert records[0]["search_keywords"] == ["Glow Booster"]


def test_import_upserts_and_never_deletes(tmp_path):
    payload = _run_export(tmp_path, ROWS)
    db, result = _run_import(tmp_path, payload, existing_rows=ROWS)

    assert result["success"] is True
    assert result["saved"] == 2
    assert db.deletes == []
    records = next(r for name, r, _k in db.upserts if name == "competitors")
    assert {
        "name": "Spa Ceylon",
        "platform": "instagram",
        "handle": "https://www.instagram.com/spacelyon",
        # P4.1 STEP 2: the saved link is stored next to the derived handle.
        "profile_url": "https://www.instagram.com/spacelyon",
        "is_active": True,
        # P5 STEP 1: alternate_domains is NOT NULL, so it is always sent.
        "alternate_domains": [],
        # P5.2 STEP 1: same for the search keywords (empty by default).
        "search_keywords": [],
    } in records


def test_import_keeps_rows_that_are_missing_from_the_file(tmp_path):
    # The regression: a stale file must not delete accounts added elsewhere.
    payload = [{"name": "Only One", "instagram_handle": "onlyone", "active": 1}]
    db, _result = _run_import(tmp_path, payload, existing_rows=ROWS)

    assert db.deletes == []
    records = next(r for name, r, _k in db.upserts if name == "competitors")
    assert len(records) == 1


def test_import_then_export_round_trips_the_handles(tmp_path):
    exported = _run_export(tmp_path, ROWS)
    db, _result = _run_import(tmp_path, exported, existing_rows=ROWS)
    records = next(r for name, r, _k in db.upserts if name == "competitors")

    instagram = [r for r in records if r["platform"] == "instagram"]
    assert instagram[0]["handle"] == "https://www.instagram.com/spacelyon"
    assert instagram[1]["handle"] == "https://www.instagram.com/beautyharbour.lk"
    tiktok = [r for r in records if r["platform"] == "tiktok"]
    assert tiktok[0]["handle"] == "https://www.tiktok.com/@spacelyon"


def test_import_rejects_a_file_that_is_not_a_json_array(tmp_path):
    path = tmp_path / "bad.json"
    path.write_text(json.dumps({"name": "not a list"}), encoding="utf-8")
    db = FakeDb([])
    with patch.object(cli, "get_db", return_value=db):
        try:
            cli.import_competitors(path)
        except SystemExit as exc:
            assert "JSON array" in str(exc)
        else:
            raise AssertionError("a non-array import file must be rejected")
    assert db.upserts == []


def test_the_cli_exposes_export_and_import_flags(tmp_path):
    calls = {}

    with patch.object(cli, "export_competitors", side_effect=lambda p: calls.update(export=p)), \
            patch.object(cli, "import_competitors", side_effect=lambda p: calls.update(import_=p)):
        cli.main(["--export", str(tmp_path / "out.json")])
        cli.main(["--import", str(tmp_path / "in.json")])

    assert calls["export"] == str(tmp_path / "out.json")
    assert calls["import_"] == str(tmp_path / "in.json")

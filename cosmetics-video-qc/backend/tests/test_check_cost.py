"""P18: the check's recorded cost must include every actor run it makes.

The ads cost was recorded, but profile snapshots were not ($0.232 recorded vs $1.31
actual). The actor-call response also sometimes omits usage; read the run detail.
"""
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from competitors import apify_client as ac
from competitors.ad_capture import capture_profile_for_row


def test_actor_cost_is_read_from_the_run_detail_when_the_call_omits_it():
    client = MagicMock()
    run = SimpleNamespace(id="run-1", default_dataset_id="ds-1", usage_total_usd=None)
    client.actor.return_value.call.return_value = run
    client.run.return_value.get.return_value = SimpleNamespace(usage_total_usd=0.123)
    client.dataset.return_value.iterate_items.return_value = []

    with patch("competitors.apify_client._get_tokens", return_value=("t1", "")), \
         patch("competitors.apify_client._get_client_for_token", return_value=client):
        meta = {}
        ac._call_actor_with_failover("meta_ads", "apify/facebook-ads-scraper", {"k": 1}, run_meta=meta)

    assert meta["cost_usd"] == 0.123
    assert meta["run_id"] == "run-1"


def test_a_zero_call_cost_is_replaced_by_the_run_detail_total():
    client = MagicMock()
    run = SimpleNamespace(id="run-1", default_dataset_id="ds-1", usage_total_usd=0.0)
    client.actor.return_value.call.return_value = run
    client.run.return_value.get.return_value = SimpleNamespace(usage_total_usd=0.008)
    client.dataset.return_value.iterate_items.return_value = []

    with patch("competitors.apify_client._get_tokens", return_value=("t1", "")), \
         patch("competitors.apify_client._get_client_for_token", return_value=client):
        meta = {}
        ac._call_actor_with_failover("youtube", "streamers/youtube-scraper", {"k": 1}, run_meta=meta)

    assert meta["cost_usd"] == 0.008, "a zero call-time cost is replaced by the run detail total"


def test_profile_snapshot_records_its_actor_cost():
    db = MagicMock()

    def fetch(platform, handle, run_meta=None):
        if run_meta is not None:
            run_meta["cost_usd"] = 0.01
        return {"followers_count": 100, "following_count": 10, "post_count": 5, "likes_total": None}

    status = capture_profile_for_row(
        db, {"id": "c1", "platform": "instagram", "handle": "example"}, "cap-1", fetch=fetch,
    )
    assert status.cost_usd == 0.01
    assert status.followers == 100
    db.table.assert_any_call("competitor_profile_snapshots")

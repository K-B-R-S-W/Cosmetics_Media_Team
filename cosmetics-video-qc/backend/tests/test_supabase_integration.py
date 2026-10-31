import os
import re
import sys
import uuid

import pytest

pytestmark = pytest.mark.supabase_integration
if "--run-supabase-integration" not in sys.argv:
    pytest.skip("requires --run-supabase-integration and a disposable Supabase project", allow_module_level=True)
integration_url = os.getenv("SUPABASE_INTEGRATION_URL")
integration_key = os.getenv("SUPABASE_INTEGRATION_SERVICE_ROLE_KEY")
production_url = os.getenv("SUPABASE_URL")
expected_ref = os.getenv("SUPABASE_INTEGRATION_EXPECTED_PROJECT_REF")
production_ref = os.getenv("SUPABASE_PRODUCTION_PROJECT_REF")


def project_ref(url):
    match = re.fullmatch(r"https://([a-z0-9]{20})\.supabase\.co/?", url or "")
    return match.group(1) if match else None


if not all((integration_url, integration_key, production_url, expected_ref, production_ref)):
    raise RuntimeError("Integration and production URLs, expected refs, and dedicated integration key are required")
integration_ref = project_ref(integration_url)
actual_production_ref = project_ref(production_url)
if not integration_ref or not actual_production_ref:
    raise RuntimeError("Supabase URLs must be canonical project URLs")
if integration_ref != expected_ref or actual_production_ref != production_ref:
    raise RuntimeError("Supabase project reference did not match its explicit expected value")
if integration_ref == production_ref or integration_url.rstrip("/") == production_url.rstrip("/"):
    raise RuntimeError("Integration project must not match production")
os.environ["SUPABASE_URL"] = integration_url
os.environ["SUPABASE_SERVICE_ROLE_KEY"] = integration_key

from db.client import get_db  # noqa: E402
from db.query_stats import get_dashboard_metrics, get_competitor_metrics  # noqa: E402
from prediction.timing import get_timing_fit  # noqa: E402
from worker.job_claim import JobClaimManager  # noqa: E402

def test_supabase_client_singleton():
    db1 = get_db()
    db2 = get_db()
    assert db1 is not None
    assert db1 is db2

def test_supabase_tables_accessible():
    db = get_db()
    for table_name in ["videos", "analysis_jobs", "competitors", "competitor_posts", "own_posts"]:
        res = db.table(table_name).select("id").limit(1).execute()
        assert res.data is not None

def test_run_scoped_fixture_is_cleaned_up():
    db = get_db()
    fixture_key = f"__integration_{uuid.uuid4().hex}"
    try:
        db.table("settings").upsert({"key": fixture_key, "value": {"test": True}}, on_conflict="key").execute()
        assert db.table("settings").select("key").eq("key", fixture_key).execute().data
    finally:
        db.table("settings").delete().eq("key", fixture_key).execute()
    assert not db.table("settings").select("key").eq("key", fixture_key).execute().data

def test_dashboard_metrics():
    metrics = get_dashboard_metrics()
    assert "videosAnalyzed" in metrics
    assert "mustFixRate" in metrics
    assert "avgQcScore" in metrics
    assert "presenters" in metrics
    assert "recentReports" in metrics
    assert isinstance(metrics["recentReports"], list)

def test_competitor_metrics():
    metrics = get_competitor_metrics()
    assert "status" in metrics
    assert "lastRun" in metrics
    assert "postsIngested" in metrics
    assert "posts" in metrics
    assert isinstance(metrics["posts"], list)

def test_timing_fit_query():
    fit = get_timing_fit(platform="instagram", content_type="product")
    assert "bucket" in fit
    assert "sample_size" in fit
    assert "note" in fit

def test_job_claim_manager():
    jcm = JobClaimManager(worker_id="test-worker-123")
    assert jcm.worker_id == "test-worker-123"

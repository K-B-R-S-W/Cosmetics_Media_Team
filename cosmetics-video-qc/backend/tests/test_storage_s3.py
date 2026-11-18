import boto3
import pytest
from moto import mock_aws

from storage import s3 as storage

BUCKET = "test-media-bucket"


def _configure_env(monkeypatch):
    monkeypatch.setenv("S3_ENDPOINT_URL", "")
    monkeypatch.setenv("S3_ENDPOINT_URL_S3", "")
    monkeypatch.setenv("S3_REGION", "us-east-1")
    monkeypatch.setenv("S3_ACCESS_KEY_ID", "testing")
    monkeypatch.setenv("S3_SECRET_ACCESS_KEY", "testing")
    monkeypatch.setenv("S3_BUCKET", BUCKET)
    monkeypatch.setenv("S3_CORS_ORIGINS", "http://localhost:3000,https://app.example.com")
    storage.reset_client()


def _create_bucket():
    boto3.client("s3", region_name="us-east-1").create_bucket(Bucket=BUCKET)


@mock_aws
def test_upload_download_exists_delete_round_trip(tmp_path, monkeypatch):
    _configure_env(monkeypatch)
    _create_bucket()

    source = tmp_path / "clip.mp4"
    payload = b"\x00\x01fake-video-bytes"
    source.write_bytes(payload)

    key = storage.upload_file(source, "uploads/video-1/clip.mp4", content_type="video/mp4")
    assert key == "uploads/video-1/clip.mp4"
    assert storage.exists(key) is True

    destination = tmp_path / "downloads" / "clip.mp4"
    returned = storage.download_file(key, destination)
    assert returned == destination
    assert destination.read_bytes() == payload
    assert not destination.with_name(destination.name + ".part").exists()

    storage.delete(key)
    assert storage.exists(key) is False


@mock_aws
def test_presign_get_contains_bucket_path_and_signature(monkeypatch):
    _configure_env(monkeypatch)
    _create_bucket()

    url = storage.presign_get("uploads/video-2/clip.mp4", expires=900)
    assert BUCKET in url
    assert "uploads/video-2/clip.mp4" in url
    assert "X-Amz-Signature=" in url
    assert "X-Amz-Expires=900" in url


@mock_aws
def test_configure_bucket_applies_cors_and_lifecycle(monkeypatch):
    _configure_env(monkeypatch)
    _create_bucket()

    results = storage.configure_bucket()
    assert results["cors"] == "ok"
    assert results["lifecycle"] == "ok"
    assert results["errors"] == {}

    client = boto3.client("s3", region_name="us-east-1")
    cors = client.get_bucket_cors(Bucket=BUCKET)["CORSRules"][0]
    assert cors["AllowedOrigins"] == ["http://localhost:3000", "https://app.example.com"]
    assert sorted(cors["AllowedMethods"]) == ["GET", "HEAD", "PUT"]
    assert cors["AllowedHeaders"] == ["*"]
    assert "ETag" in cors["ExposeHeaders"]

    rules = client.get_bucket_lifecycle_configuration(Bucket=BUCKET)["Rules"]
    assert rules[0]["Expiration"]["Days"] == 14
    assert rules[0]["Status"] == "Enabled"
    assert {rule["Filter"]["Prefix"] for rule in rules} == set(storage.EXPIRING_PREFIXES)


def test_lifecycle_rules_never_cover_the_preview_prefixes():
    rules = storage.lifecycle_configuration()["Rules"]
    expiring = {rule["Filter"]["Prefix"] for rule in rules}
    assert expiring == set(storage.EXPIRING_PREFIXES)
    for rule in rules:
        assert rule["Expiration"]["Days"] == 14
        assert rule["Status"] == "Enabled"
        assert rule["Filter"]["Prefix"].endswith("/")
        for preview in ("competitor-posts/previews", "competitor-ads/previews"):
            assert not preview.startswith(rule["Filter"]["Prefix"])


@mock_aws
def test_check_bucket_reports_every_step(monkeypatch):
    _configure_env(monkeypatch)
    _create_bucket()

    result = storage.check_bucket()
    assert result["steps"]["put"] == "ok"
    assert result["steps"]["head"] == "ok"
    assert result["steps"]["get"] == "ok"
    assert result["steps"]["delete"] == "ok"
    assert "error" not in result["steps"]
    assert storage.exists(result["key"]) is False


def test_missing_bucket_raises_config_error(monkeypatch):
    monkeypatch.setenv("S3_BUCKET", "")
    monkeypatch.setenv("S3_ACCESS_KEY_ID", "testing")
    monkeypatch.setenv("S3_SECRET_ACCESS_KEY", "testing")
    storage.reset_client()

    with pytest.raises(storage.StorageConfigError):
        storage.presign_get("uploads/x.mp4")


def test_missing_credentials_raise_config_error(monkeypatch):
    monkeypatch.setenv("S3_BUCKET", BUCKET)
    monkeypatch.setenv("S3_ACCESS_KEY_ID", "")
    monkeypatch.setenv("S3_SECRET_ACCESS_KEY", "")
    storage.reset_client()

    with pytest.raises(storage.StorageConfigError):
        storage.exists("uploads/x.mp4")


def test_keys_with_parent_traversal_are_rejected(monkeypatch):
    _configure_env(monkeypatch)

    for bad in ("uploads/../../etc/passwd", "..", ""):
        with pytest.raises(ValueError):
            storage.presign_get(bad)

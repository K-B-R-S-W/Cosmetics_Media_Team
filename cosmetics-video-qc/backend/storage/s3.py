"""Provider-neutral S3-compatible object storage.

Videos, frames, reports and people reference crops live in one private bucket.
The default deployment target is Tigris, but nothing here is provider specific:
swapping in R2, B2 or real AWS S3 is an ``.env`` change.

Configuration is read only from the ``S3_*`` variables, never from ``AWS_*``, so
unrelated AWS credentials on a developer machine can never be used by accident::

    S3_ENDPOINT_URL   (alias: S3_ENDPOINT_URL_S3)   e.g. https://t3.storage.dev
    S3_REGION         (default "auto")
    S3_ACCESS_KEY_ID
    S3_SECRET_ACCESS_KEY
    S3_BUCKET
    S3_CORS_ORIGINS   (comma separated, default http://localhost:3000)

CLI::

    python -m storage.s3 --configure   # CORS + 14-day lifecycle through the API
    python -m storage.s3 --check       # put, head, get, delete one tiny object
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

import boto3
from botocore.client import Config
from botocore.exceptions import BotoCoreError, ClientError
from dotenv import load_dotenv

load_dotenv()

LIFECYCLE_DAYS = 14
DEFAULT_CORS_ORIGINS = "http://localhost:3000"
CORS_METHODS = ["GET", "PUT", "HEAD"]
CORS_EXPOSE_HEADERS = ["ETag"]
# P-IMG: only prefixes whose objects are regenerable may expire. The two preview
# prefixes are deliberately absent: Post Growth tracks posts older than the CDN link, so
# its cached poster must survive. S3 lifecycle has no "exclude prefix", hence one scoped
# expiration rule per expiring prefix instead of the old whole-bucket rule.
# videos/ and frames/ are legacy prefixes with no current writer in this repo, but old
# objects may still exist; keeping an expiry rule is harmless and avoids orphaned media.
#
# RUN 11 / F-04: reports/ is deliberately NOT here. A finished report PDF is the audit
# trail and is not regenerable (the worker builds it once, at completion, and stores
# the key in reports.pdf_key). It used to expire after 14 days while the key stayed
# forever, so every older History row offered a download that 403'd. The frontend
# presign path also HEADs the object and reports "expired" if an old object is gone.
EXPIRING_PREFIXES = ("uploads/", "videos/", "frames/", "healthcheck/")

_client = None


class StorageConfigError(RuntimeError):
    """Raised when the S3_* configuration is incomplete."""


def endpoint_url() -> str:
    return (os.getenv("S3_ENDPOINT_URL") or os.getenv("S3_ENDPOINT_URL_S3") or "").strip()


def bucket_name() -> str:
    bucket = (os.getenv("S3_BUCKET") or "").strip()
    if not bucket:
        raise StorageConfigError("S3_BUCKET is not set")
    return bucket


def region_name() -> str:
    return (os.getenv("S3_REGION") or "auto").strip() or "auto"


def cors_origins() -> list[str]:
    raw = os.getenv("S3_CORS_ORIGINS") or DEFAULT_CORS_ORIGINS
    origins = [item.strip() for item in raw.split(",") if item.strip()]
    return origins or [DEFAULT_CORS_ORIGINS]


def _credentials() -> tuple[str, str]:
    access_key = (os.getenv("S3_ACCESS_KEY_ID") or "").strip()
    secret_key = (os.getenv("S3_SECRET_ACCESS_KEY") or "").strip()
    if not access_key or not secret_key:
        raise StorageConfigError("S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY must both be set")
    return access_key, secret_key


def get_client():
    """Return a cached S3 client. Credentials are passed explicitly (no AWS_* fallback)."""
    global _client
    if _client is not None:
        return _client

    access_key, secret_key = _credentials()
    session = boto3.session.Session(
        aws_access_key_id=access_key,
        aws_secret_access_key=secret_key,
        region_name=region_name(),
    )
    _client = session.client(
        "s3",
        endpoint_url=endpoint_url() or None,
        config=Config(
            signature_version="s3v4",
            s3={"addressing_style": "path"},
            retries={"max_attempts": 3, "mode": "standard"},
        ),
    )
    return _client


def reset_client() -> None:
    """Drop the cached client (used by tests and after an .env change)."""
    global _client
    _client = None


def _safe_key(key: str) -> str:
    clean = str(key or "").replace("\\", "/").strip()
    if not clean:
        raise ValueError("object key must not be empty")
    parts = [part for part in clean.split("/") if part not in ("", ".")]
    if any(part == ".." for part in parts):
        raise ValueError(f"refusing object key with parent traversal: {key!r}")
    return "/".join(parts)


def upload_file(path: str | Path, key: str, content_type: str | None = None) -> str:
    """Upload a local file. Returns the stored key."""
    safe_key = _safe_key(key)
    extra = {"ContentType": content_type} if content_type else None
    get_client().upload_file(str(path), bucket_name(), safe_key, ExtraArgs=extra)
    return safe_key


def is_configured() -> bool:
    """True when every S3_* value needed to store or sign an object is present."""
    try:
        return bool(endpoint_url() and bucket_name() and all(_credentials()))
    except StorageConfigError:
        return False


def upload_bytes(data: bytes, key: str, content_type: str | None = None) -> str:
    """Upload raw bytes (P4.2: the cached poster of a competitor ad). Returns the key."""
    safe_key = _safe_key(key)
    extra = {"ContentType": content_type} if content_type else {}
    get_client().put_object(Bucket=bucket_name(), Key=safe_key, Body=data, **extra)
    return safe_key


def download_file(key: str, dest_path: str | Path) -> Path:
    """Download an object to ``dest_path`` (written atomically). Returns the path."""
    safe_key = _safe_key(key)
    destination = Path(dest_path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_name(destination.name + ".part")
    try:
        get_client().download_file(bucket_name(), safe_key, str(temporary))
        os.replace(temporary, destination)
    finally:
        if temporary.exists():
            temporary.unlink(missing_ok=True)
    return destination


def delete(key: str) -> None:
    get_client().delete_object(Bucket=bucket_name(), Key=_safe_key(key))


def exists(key: str) -> bool:
    try:
        get_client().head_object(Bucket=bucket_name(), Key=_safe_key(key))
        return True
    except ClientError as exc:
        code = str(exc.response.get("Error", {}).get("Code", ""))
        if code in ("404", "NoSuchKey", "NotFound"):
            return False
        raise


def presign_get(key: str, expires: int = 3600) -> str:
    """Presigned GET URL. Never log the result."""
    return get_client().generate_presigned_url(
        "get_object",
        Params={"Bucket": bucket_name(), "Key": _safe_key(key)},
        ExpiresIn=int(expires),
    )


def cors_rule() -> dict:
    return {
        "AllowedOrigins": cors_origins(),
        "AllowedMethods": list(CORS_METHODS),
        "AllowedHeaders": ["*"],
        "ExposeHeaders": list(CORS_EXPOSE_HEADERS),
        "MaxAgeSeconds": 3600,
    }


def _expiry_rule(prefix: str) -> dict:
    """One pure expiration rule for one regenerable prefix."""
    slug = prefix.strip("/").replace("/", "-") or "objects"
    return {
        "ID": f"expire-{slug}-{LIFECYCLE_DAYS}-days",
        "Status": "Enabled",
        "Filter": {"Prefix": prefix},
        "Expiration": {"Days": LIFECYCLE_DAYS},
    }


def lifecycle_configuration() -> dict:
    # Tigris (and some other S3-compatible services) only accept a pure expiration
    # rule, so no AbortIncompleteMultipartUpload here. The whole-bucket rule used to
    # delete competitor-posts/previews and competitor-ads/previews after 14 days; the
    # scoped rules below deliberately leave both preview prefixes without any expiry.
    return {"Rules": [_expiry_rule(prefix) for prefix in EXPIRING_PREFIXES]}


def _error_payload(exc: Exception) -> dict:
    if isinstance(exc, ClientError):
        error = exc.response.get("Error", {}) or {}
        return {
            "error": error.get("Code") or "ClientError",
            "message": error.get("Message"),
            "operation": (exc.response.get("ResponseMetadata", {}) or {}).get("RequestId"),
        }
    return {"error": type(exc).__name__, "message": str(exc)}


def configure_bucket() -> dict:
    """Apply the CORS rule and the scoped 14-day expiry rules through the S3 API.

    Applying REPLACES the bucket's current lifecycle configuration (S3 has no append
    operation), so the two preview prefixes are left with no rule at all.
    """
    client = get_client()
    bucket = bucket_name()
    results = {"bucket": bucket, "cors": "ok", "lifecycle": "ok", "errors": {}}

    try:
        client.put_bucket_cors(Bucket=bucket, CORSConfiguration={"CORSRules": [cors_rule()]})
    except (ClientError, BotoCoreError) as exc:
        results["cors"] = "failed"
        results["errors"]["cors"] = _error_payload(exc)

    try:
        client.put_bucket_lifecycle_configuration(
            Bucket=bucket, LifecycleConfiguration=lifecycle_configuration()
        )
    except (ClientError, BotoCoreError) as exc:
        results["lifecycle"] = "failed"
        results["errors"]["lifecycle"] = _error_payload(exc)

    return results


def check_bucket() -> dict:
    """Put, head, get and delete one tiny object to prove the credentials work."""
    import uuid

    client = get_client()
    bucket = bucket_name()
    key = f"healthcheck/{uuid.uuid4().hex}.txt"
    payload = b"cosmetics-video-qc storage check"
    steps = {}

    try:
        client.put_object(Bucket=bucket, Key=key, Body=payload, ContentType="text/plain")
        steps["put"] = "ok"
        head = client.head_object(Bucket=bucket, Key=key)
        steps["head"] = "ok"
        body = client.get_object(Bucket=bucket, Key=key)["Body"].read()
        steps["get"] = "ok" if body == payload else "mismatch"
        return {"bucket": bucket, "key": key, "steps": steps, "size": head.get("ContentLength")}
    except (ClientError, BotoCoreError) as exc:
        steps["error"] = _error_payload(exc)
        return {"bucket": bucket, "key": key, "steps": steps}
    finally:
        try:
            client.delete_object(Bucket=bucket, Key=key)
            steps["delete"] = "ok"
        except (ClientError, BotoCoreError) as exc:
            steps["delete"] = _error_payload(exc)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog="python -m storage.s3",
        description="Configure and check the S3-compatible object storage bucket.",
    )
    parser.add_argument("--configure", action="store_true", help="apply the CORS rule and the scoped 14-day expiry rules")
    parser.add_argument("--check", action="store_true", help="put/head/get/delete one tiny object")
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="print the CORS and lifecycle rule set that WOULD be applied; change nothing",
    )
    args = parser.parse_args(argv)

    if not args.configure and not args.check and not args.dry_run:
        parser.error("choose --configure, --check and/or --dry-run")

    exit_code = 0
    try:
        if args.dry_run:
            print(f"bucket: {bucket_name()}")
            print(f"CORS origins: {cors_origins()}")
            print("Lifecycle rule set that WOULD be applied:")
            print(json.dumps(lifecycle_configuration(), indent=2))
            print(
                "Dry run only: nothing was changed. Applying with --configure REPLACES the "
                "bucket's current lifecycle rules."
            )
            return 0

        if args.configure:
            results = configure_bucket()
            print(f"bucket: {results['bucket']}")
            print(f"CORS: {results['cors']}")
            print(f"Lifecycle: {results['lifecycle']}")
            for name, error in results["errors"].items():
                print(f"{name} error JSON:")
                print(json.dumps(error, indent=2, default=str))
            if results["errors"]:
                exit_code = 1
                print(
                    "The access key may be bucket-scoped without permission to change bucket "
                    "settings. Set this rule in the provider console instead.",
                    file=sys.stderr,
                )
            else:
                prefixes = ", ".join(EXPIRING_PREFIXES)
                print(
                    f"OK: CORS {cors_origins()} and {LIFECYCLE_DAYS}-day expiry on "
                    f"{prefixes} applied; competitor previews are kept."
                )

        if args.check:
            result = check_bucket()
            print(f"bucket: {result['bucket']}")
            for step, state in result["steps"].items():
                print(f"  {step}: {state if isinstance(state, str) else json.dumps(state, default=str)}")
            if "error" in result["steps"]:
                exit_code = 1
                print("Storage check failed. See the error JSON above.", file=sys.stderr)
            else:
                print("OK: put, head, get and delete all succeeded.")
    except StorageConfigError as exc:
        print(f"Configuration error: {exc}", file=sys.stderr)
        return 2
    except (ClientError, BotoCoreError) as exc:
        print(json.dumps(_error_payload(exc), indent=2, default=str), file=sys.stderr)
        return 1
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())


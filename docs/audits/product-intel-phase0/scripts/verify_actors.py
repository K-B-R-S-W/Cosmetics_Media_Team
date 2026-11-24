"""Step B4 — verify the shortlisted actors against CURRENT Apify metadata.

Read-only: this script only GETs Apify API endpoints and Store pages. It never starts
a run, never spends money, and never prints or writes a token.

For each shortlisted actor it records what Phase 1 would have to build against:
  * the pricing model and the exact billing events, with the date the price was read;
  * minimum charges / start fee;
  * every input-schema property (so store-wide crawl support is provable, not assumed);
  * the output fields the actor documents;
  * platform support, limits, last update, run count and rating;
  * whether ``maxItems`` and ``maxTotalChargeUsd`` appear in the input schema at all.

The account's own usage and limits are also read (never the email or the token).

Run:
    python scripts/verify_actors.py [--out data/actor_verification.json]
"""

from __future__ import annotations

import argparse
import json
import os
import re
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[4] / "cosmetics-video-qc" / "backend"
AUDIT_ROOT = Path(__file__).resolve().parent.parent

API = "https://api.apify.com/v2"
STORE_PAGE = "https://apify.com/{actor}"

SHORTLIST = (
    "apify/e-commerce-scraping-tool",
    "owlabee/ecommerce-scraper",
    "topapi/ecommerce-product-scraper",
    "subimpact/shopify-store-products",
    "digital_influx/product-data",
)

# The two caps Phase 0 depends on. Their presence in the schema decides whether the
# spend guard can be enforced by the actor itself or only by us after the fact.
CAP_FIELDS = ("maxTotalChargeUsd", "maxItems", "maxItemsPerRun", "maxResults")


def _token() -> str:
    """The product-intel primary token, read in-process and never returned to a caller."""
    from dotenv import load_dotenv

    load_dotenv(BACKEND / ".env")
    token = (os.getenv("APIFY_API_TOKEN_PRODUCT_INTEL_1") or "").strip()
    if not token:
        raise SystemExit("APIFY_API_TOKEN_PRODUCT_INTEL_1 is not set in backend/.env")
    return token


def _redact(text: str, token: str) -> str:
    """Never let a token reach stdout, a file or an error message."""
    if not token:
        return text
    return str(text).replace(token, "[redacted]")


def api_get(path: str, token: str, *, params: str = "") -> tuple[int, dict | None, str]:
    """(status, parsed json, redacted error text) for one read-only API GET."""
    url = f"{API}{path}"
    if params:
        url = f"{url}?{params}"
    request = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/json",
            "User-Agent": "CosmeticsLK-ProductIntelAudit/0.1",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=40) as response:
            body = response.read().decode("utf-8", "replace")
            return response.status, json.loads(body) if body.strip() else {}, ""
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            detail = exc.read().decode("utf-8", "replace")[:400]
        except Exception:  # noqa: BLE001 - a body read failure must not hide the status
            detail = ""
        return exc.code, None, _redact(f"HTTP {exc.code}: {detail}", token)
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
        return 0, None, _redact(f"{type(exc).__name__}: {exc}", token)


def _api_slug(actor: str) -> str:
    """``apify/e-commerce-scraping-tool`` -> ``apify~e-commerce-scraping-tool``.

    The Apify API addresses an actor by ``username~name``; the slash form used by the
    Store URL is a 404 on every ``/acts`` endpoint (verified in this run).
    """
    return actor.replace("/", "~", 1)


def actor_metadata(actor: str, token: str) -> dict:
    """Actor record + default build, which is where the input schema lives."""
    result: dict = {"actor": actor, "read_at": datetime.now(timezone.utc).isoformat()}
    slug = _api_slug(actor)

    status, payload, error = api_get(f"/acts/{slug}", token)
    result["actor_status"] = status
    if error:
        result["actor_error"] = error
    record = (payload or {}).get("data") if isinstance(payload, dict) else None
    if isinstance(record, dict):
        result["title"] = record.get("title")
        result["username"] = record.get("username")
        result["is_public"] = record.get("isPublic")
        result["created_at"] = record.get("createdAt")
        result["modified_at"] = record.get("modifiedAt")
        result["stats"] = record.get("stats")
        result["default_run_options"] = record.get("defaultRunOptions")

    # The default build carries inputSchema and readme; both are read-only reads.
    status, payload, error = api_get(f"/acts/{slug}/builds/default", token)
    result["build_status"] = status
    if error:
        result["build_error"] = error
    build = (payload or {}).get("data") if isinstance(payload, dict) else None
    if isinstance(build, dict):
        result["build_number"] = build.get("buildNumber")
        result["build_finished_at"] = build.get("finishedAt")
        result["actor_definition"] = {
            key: (build.get("actorDefinition") or {}).get(key)
            for key in ("actorSpecification", "title", "version", "readme")
        }
        schema = build.get("inputSchema")
        if isinstance(schema, str):
            try:
                schema = json.loads(schema)
            except ValueError:
                schema = None
        if isinstance(schema, dict):
            properties = schema.get("properties") or {}
            result["input_property_count"] = len(properties)
            result["input_properties"] = {
                name: {
                    "type": (definition or {}).get("type"),
                    "title": (definition or {}).get("title"),
                    "editor": (definition or {}).get("editor"),
                    "description": str((definition or {}).get("description") or "")[:220],
                    "default": (definition or {}).get("default"),
                    "enum": (definition or {}).get("enum"),
                }
                for name, definition in properties.items()
            }
            result["caps_present"] = {
                field: field in properties for field in CAP_FIELDS
            }
            # What "store-wide crawl" means for each actor: at least one input that
            # takes a whole storefront (or a category listing) rather than single URLs.
            store_crawl_inputs = [
                name
                for name in ("storeUrls", "listingUrls", "categoryUrls", "productUrls", "startUrls")
                if name in properties
            ]
            result["store_crawl_inputs"] = store_crawl_inputs
            result["supports_store_crawl"] = bool(store_crawl_inputs)
            result["item_cap_inputs"] = [
                name
                for name in ("maxProductResults", "maxProductsPerStore", "maxItems",
                             "maxResultsPerUrl", "maxListingPages")
                if name in properties
            ]
            result["variant_inputs"] = [
                name
                for name in ("includeVariants", "splitVariants", "granularity")
                if name in properties
            ]
            result["gtin_inputs"] = [
                name for name in ("onlyWithGtin",) if name in properties
            ]
        else:
            result["input_property_count"] = None
            result["caps_present"] = dict.fromkeys(CAP_FIELDS, False)
            result["supports_store_crawl"] = None
        definition_readme = str((build.get("actorDefinition") or {}).get("readme") or "")
        result["readme_chars"] = len(definition_readme)
        result["readme_pricing_snippets"] = _pricing_snippets(definition_readme)

    return result


def _pricing_snippets(readme: str) -> list[str]:
    """Lines of the readme that talk about price, billing or charges."""
    hits = []
    for line in readme.splitlines():
        lowered = line.lower()
        if any(word in lowered for word in ("price", "pricing", "$", "billing", "charge", "per 1,000", "pay per")):
            cleaned = re.sub(r"\s+", " ", line).strip()
            if cleaned and len(hits) < 40:
                hits.append(cleaned[:300])
    return hits


def store_pricing(actor: str, token: str) -> dict:
    """The public Store record: pricing model, run count, rating and monetisation."""
    result: dict = {"actor": actor}
    slug = _api_slug(actor)
    status, payload, error = api_get(f"/store/acts/{slug}", token)
    result["store_status"] = status
    if error:
        result["store_error"] = error
    record = (payload or {}).get("data") if isinstance(payload, dict) else None
    if isinstance(record, dict):
        result["store_title"] = record.get("title")
        result["store_name"] = record.get("name")
        result["store_username"] = record.get("username")
        result["store_stats"] = record.get("stats")
        result["pricing_model"] = record.get("pricingModel") or record.get("pricing")
        result["current_pricing_info"] = record.get("currentPricingInfo")
        result["notice"] = record.get("notice")
        result["categories"] = record.get("categories")
        result["is_deprecated"] = record.get("isDeprecated")
        result["picture_url_present"] = bool(record.get("pictureUrl"))
    return result


def account_usage(token: str) -> dict:
    """Current usage and limits. Never the email, never the token."""
    result: dict = {"read_at": datetime.now(timezone.utc).isoformat()}

    status, payload, error = api_get("/users/me", token)
    result["me_status"] = status
    if error:
        result["me_error"] = error
    me = (payload or {}).get("data") if isinstance(payload, dict) else None
    if isinstance(me, dict):
        # Deliberately excluded: email, username, proxy password, profile fields.
        result["account"] = {
            "plan": (me.get("plan") or {}).get("id") if isinstance(me.get("plan"), dict) else me.get("plan"),
            "is_paying": (me.get("plan") or {}).get("isPayAsYouGo") if isinstance(me.get("plan"), dict) else None,
        }

    status, payload, error = api_get("/users/me/limits", token)
    result["limits_status"] = status
    if error:
        result["limits_error"] = error
    limits = (payload or {}).get("data") if isinstance(payload, dict) else None
    if isinstance(limits, dict):
        monthly = limits.get("monthlyUsageCycle") or {}
        result["limits"] = {
            "monthly_usage_cycle": {
                key: monthly.get(key)
                for key in ("startAt", "endAt")
                if isinstance(monthly, dict)
            },
            "current": limits.get("current"),
            "limits": limits.get("limits"),
            "using_proxy": None,
        }
    return result


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Step B4 actor verification (read-only)")
    parser.add_argument(
        "--out",
        default=str(AUDIT_ROOT / "data" / "actor_verification.json"),
        help="where to write the JSON",
    )
    args = parser.parse_args(argv)

    token = _token()
    output = {
        "read_at": datetime.now(timezone.utc).isoformat(),
        "note": "Read-only Apify API and Store metadata. No actor run was started.",
        "account": account_usage(token),
        "actors": [],
    }

    # Phase 0 allows US$15.00 in total. The account's own monthly ceiling is a HARD
    # limit that no Phase 0 guard can raise, so it is reported explicitly.
    phase0_cap = 15.00
    limits = (output["account"].get("limits") or {}).get("limits") or {}
    plan_cap = limits.get("maxMonthlyUsageUsd")
    spent = ((output["account"].get("limits") or {}).get("current") or {}).get("monthlyUsageUsd")
    output["budget_viability"] = {
        "phase0_hard_cap_usd": phase0_cap,
        "account_max_monthly_usage_usd": plan_cap,
        "account_monthly_usage_usd_so_far": spent,
        "headroom_usd": (None if plan_cap is None else round(float(plan_cap) - float(spent or 0), 2)),
        "can_spend_the_full_phase0_cap": (
            None if plan_cap is None else float(plan_cap) >= phase0_cap
        ),
        "verdict": (
            "the account ceiling is BELOW the US$15.00 Phase 0 cap; the pilot can only "
            "spend up to the account ceiling"
            if plan_cap is not None and float(plan_cap) < phase0_cap
            else "the account ceiling accommodates the Phase 0 cap"
        ),
    }

    for actor in SHORTLIST:
        print(f"verifying {actor}")
        entry = actor_metadata(actor, token)
        entry["store"] = store_pricing(actor, token)
        output["actors"].append(entry)

    destination = Path(args.out)
    destination.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(output, indent=2, ensure_ascii=False)
    # Final safety net: the token must not appear even if an API echoed it back.
    text = _redact(text, token)
    destination.write_text(text, encoding="utf-8")

    print()
    print(f"{'actor':42} {'status':7} {'props':6} {'maxItems':9} {'maxCharge':10} crawl  modified")
    for entry in output["actors"]:
        caps = entry.get("caps_present") or {}
        print(
            f"{entry['actor']:42} {str(entry.get('actor_status')):7} "
            f"{str(entry.get('input_property_count')):6} "
            f"{str(caps.get('maxItems')):9} {str(caps.get('maxTotalChargeUsd')):10} "
            f"{str(entry.get('supports_store_crawl')):6} {str(entry.get('modified_at'))[:10]}"
        )
    print(f"\nwrote {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

"""Add ONE of our products from a pasted link and match it against saved offers.

Our own store is the only thing read. Competitors are not contacted: candidates
come from the offers earlier scans saved, through the same generator, thresholds
and automatic rules as a scan. Only this product's own pairs are written, and no
existing match is retired.
"""

from __future__ import annotations

from typing import Any

from product_intel import check_reads, checks, matching_service, normalise
from product_intel import repository as repo
from product_intel.extract import shopify
from product_intel.host_cooldowns import DbHostCooldownStore
from product_intel.known_brands import build_known_brands
from product_intel.matching import generate_candidates
from product_intel.models import StoreConfig
from product_intel.polite_http import PoliteHttp

ADDED_VIA_LINK = "link"
SAVED = "saved"
MATCHED = "matched"
ADDED = "added"

READ_ERRORS = {
    check_reads.GONE: "Our store has no published product at that link.",
    check_reads.BLOCKED: "Our store is limiting how often it can be read. Try again later.",
    check_reads.FAILED: "The product could not be read from our store.",
}


# ------------------------------------------------------------------- reading ----


def _absolute(url: Any) -> str | None:
    text = str(url or "").strip()
    if not text:
        return None
    return f"https:{text}" if text.startswith("//") else text


def feed_product(document: dict) -> dict:
    """A ``.js`` product in the ``products.json`` shape a scan reads.

    ``.js`` prices are integer cents, the type is called ``type`` and images are
    bare URL strings.
    """

    def money(cents: Any) -> str | None:
        if not isinstance(cents, int) or isinstance(cents, bool):
            return None
        return f"{cents / 100:.2f}"

    variants = []
    for variant in document.get("variants") or []:
        featured = variant.get("featured_image")
        src = _absolute(featured.get("src")) if isinstance(featured, dict) else None
        variants.append(
            {
                **variant,
                "price": money(variant.get("price")),
                "compare_at_price": money(variant.get("compare_at_price")) or None,
                "featured_image": {"src": src} if src else None,
            }
        )
    images = [{"src": _absolute(url)} for url in document.get("images") or [] if _absolute(url)]
    return {
        "id": document.get("id"),
        "handle": document.get("handle"),
        "title": document.get("title"),
        "vendor": document.get("vendor"),
        "product_type": document.get("type"),
        "images": images,
        "variants": variants,
    }


def read_own_product(
    store: StoreConfig,
    handle: str,
    *,
    db: Any,
    client: PoliteHttp | None = None,
    transport_options: dict | None = None,
) -> tuple[check_reads.Read, dict | None]:
    """(the read, the product row a scan would build), from our own store."""
    own_client = client or PoliteHttp(
        timeout_sec=checks.REQUEST_TIMEOUT_SEC,
        rate_limit_budget_sec=checks.RATE_LIMIT_WAIT_SEC,
        host_cooldowns=DbHostCooldownStore(db),
    )
    transport = check_reads.transport_for(
        store, own_client, db=db, **(transport_options or {})
    )
    try:
        read = check_reads.read_document(
            own_client,
            transport,
            check_reads.shopify_url(store, handle),
            check_reads.decode_product_js,
        )
    finally:
        if transport is not None:
            transport.close()
        if client is None:
            own_client.close()
    if read.status != check_reads.PRICE_READ:
        return read, None
    product = feed_product(read.document)
    if not product["id"] or not product["handle"] or not product["title"]:
        return check_reads.Read(check_reads.FAILED, message="unexpected body"), None
    rows = [shopify._variant_row(store, product, item) for item in product["variants"]]  # noqa: SLF001
    return read, shopify._product_row(store, product, rows)  # noqa: SLF001


# ---------------------------------------------------------------- registering ----


def register(store_id: str, product: dict, *, db: Any) -> str:
    """The own product id, writing the rows a scan would write when it is new."""
    external_id = str(product["external_product_id"])
    existing = repo.get_own_product_by_external(store_id, external_id, db=db)
    if existing and repo.select_all(
        repo.OWN_VARIANTS, select="id", filters=(("own_product_id", [existing["id"]]),), db=db
    ):
        # Already known (e.g. a renamed handle). What is stored is left as it is.
        return str(existing["id"])

    from product_intel.worker import _persist_own_catalogue

    known_brands = build_known_brands(repo.list_own_variants(db=db))
    try:
        _persist_own_catalogue(
            store_id=store_id,
            scan_id=None,
            observed_at=checks._now(),  # noqa: SLF001
            products=[product],
            db=db,
            known_brands=known_brands,
        )
    finally:
        # Marked even if the variants failed to save, so pasting again repairs it.
        saved = repo.get_own_product_by_external(store_id, external_id, db=db)
        if saved:
            repo.update_row(
                repo.OWN_PRODUCTS, str(saved["id"]), {"added_via": ADDED_VIA_LINK}, db=db
            )
    if not saved:
        raise RuntimeError("the product was not saved")
    return str(saved["id"])


# ------------------------------------------------------------------- matching ----


def _brand_spellings(brands: set[str]) -> list[str]:
    """Every stored ``brand_key`` a scan would treat as one of ``brands``, plus
    the values it treats as no brand."""
    store_aliases, store_tokens, code_aliases = normalise.brand_tables()
    aliases = {**code_aliases, **store_aliases}
    spellings = set(brands)
    spellings.update(alias for alias, key in aliases.items() if key in brands)
    spellings.update(normalise.GENERIC_BRANDS)
    spellings.update(store_tokens)
    spellings.add("")
    return sorted(spellings)


def saved_offers_for(variants: list[dict], *, db: Any) -> list[dict]:
    """The saved offers the generator could pair with these variants.

    Mirrors its blocking: same GTIN or manufacturer code, same brand, or no
    brand. A variant of ours with no brand is compared with everything, as in a
    scan, so only then is the whole table read.
    """
    brands = {
        normalise.brand_key(row.get("brand_key") or row.get("brand_raw")) for row in variants
    }
    columns = repo.OFFER_MATCH_COLUMNS
    if "" in brands:
        return repo.select_all(repo.OFFERS, select=columns, db=db)

    found: dict[str, dict] = {}

    def add(column: str, values: list[str]) -> None:
        if not values:
            return
        for row in repo.select_all(
            repo.OFFERS, select=columns, filters=((column, values),), db=db
        ):
            found[str(row["id"])] = row

    add("brand_key", _brand_spellings(brands))
    for row in repo.list_offers_without_brand_key(select=columns, db=db):
        found[str(row["id"])] = row
    add("gtin", sorted({str(row["gtin"]) for row in variants if row.get("gtin")}))
    add(
        "manufacturer_code",
        sorted({str(row["manufacturer_code"]) for row in variants if row.get("manufacturer_code")}),
    )
    return list(found.values())


def _rivals(
    own_variants: list[dict],
    mine: list[dict],
    offers: list[dict],
    offer_ids: list[str],
    existing: list[dict],
) -> list[dict]:
    """Pairs a full scan would also make between these listings and OTHER products.

    A product no competitor scan has matched yet has no match row, so without
    this a listing two of our products could be would be accepted for the new
    one. These are counted for ambiguity only and are never written.
    """
    wanted = set(offer_ids)
    ids = {str(row["id"]) for row in mine}
    stored = {(str(row.get("own_variant_id")), str(row.get("offer_id"))) for row in existing}
    others = [row for row in own_variants if str(row.get("id")) not in ids]
    return [
        row
        for row in generate_candidates(others, [o for o in offers if str(o["id"]) in wanted])
        if (str(row["own_variant_id"]), str(row["offer_id"])) not in stored
    ]


def match_product(product_id: str, *, db: Any) -> int:
    """Pair one own product with the saved offers. Returns the rows written."""
    # Every own variant: the rules count families and groups over all of them.
    own_variants = repo.list_own_variants(db=db)
    mine = [row for row in own_variants if str(row.get("own_product_id")) == product_id]
    if not mine:
        return 0
    offers = saved_offers_for(mine, db=db)
    candidates = generate_candidates(mine, offers)
    if not candidates:
        return 0
    offer_ids = sorted({str(row["offer_id"]) for row in candidates})
    # The rows other products already have on these offers: read to judge
    # ambiguity, never written.
    existing = repo.select_all(
        repo.MATCHES,
        select=repo.MATCH_RULE_COLUMNS,
        filters=(("offer_id", offer_ids),),
        db=db,
    )
    written = matching_service.persist_candidates(
        candidates,
        scan_id=None,
        db=db,
        existing_matches=existing + _rivals(own_variants, mine, offers, offer_ids, existing),
        own_variants_by_id={str(row["id"]): row for row in own_variants},
        offers_by_id={str(row["id"]): row for row in offers},
        # Nothing may be retired: no pair here was "evaluated and not produced".
        evaluated_offer_ids=set(),
        known_offer_ids={str(row.get("offer_id")) for row in existing} | set(offer_ids),
    )
    return len(written)


# ------------------------------------------------------------------- the job ----


def run_add(
    check: dict,
    *,
    db: Any,
    client: PoliteHttp | None = None,
    transport_options: dict | None = None,
) -> str:
    check_id = str(check["id"])
    handle = str(check["product_handle"])
    rows = [row for row in repo.list_stores(db=db) if row.get("is_own")]
    if not rows:
        raise ValueError("our own store is not configured")
    store = StoreConfig.from_row(rows[0])

    def finish(status: str, **fields: Any) -> str:
        repo.update_check(
            check_id,
            {"status": status, "finished_at": checks._now(), **fields},  # noqa: SLF001
            db=db,
        )
        return status

    read, product = read_own_product(
        store, handle, db=db, client=client, transport_options=transport_options
    )
    if product is None:
        message = READ_ERRORS.get(read.status, READ_ERRORS[check_reads.FAILED])
        return finish("failed", error_message=message)

    product_id = register(store.id, product, db=db)
    match_product(product_id, db=db)

    entries, _, _, _ = checks.plan_stores({"own_product_id": product_id}, db=db)
    for entry in entries:
        for item in entry["listings"]:
            item["status"] = SAVED
        if entry["listings"]:
            entry["status"] = ADDED if entry["is_own"] else MATCHED
    try:
        repo.bump_data_epoch(f"add:{check_id}", db=db)
    except Exception:  # noqa: BLE001 - the rows are already saved
        checks.logger.warning("could not bump the Product Intel data epoch", exc_info=True)
    return finish("complete", own_product_id=product_id, stores=entries, changed=True)

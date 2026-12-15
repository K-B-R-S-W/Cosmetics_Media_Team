""""Search stores": look for listings of ONE of our products we have not matched.

The results are SUGGESTIONS. Search found only 76 of 100 known listings and some
of what it finds is the wrong product, so nothing here writes an offer or a
match: a person accepts or rejects each one (the web app writes those rows).
A suggestion lives in its own table, where no scan looks.

The offer stored with a suggestion is built exactly as a scan of that store would
build it, so a later scan updates it in place and the match a person made keeps
the same evidence.

Cost is capped per search: requests per store and Bright Data credits in total.
Direct first, host cooldowns, Retry-After and the Bright Data trigger, budget
and competitor reserve are the ones "Check price" uses.
"""

from __future__ import annotations

import logging
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from typing import Any, Callable
from urllib.parse import quote, urlencode, urlsplit

from product_intel import brightdata_fallback as bd
from product_intel import check_reads, checks, matching
from product_intel import repository as repo
from product_intel.extract import shopify, woocommerce
from product_intel.extract.custom import base as custom_base
from product_intel.extract.custom.registry import module_for
from product_intel.flags import suspect_flags
from product_intel.host_cooldowns import DbHostCooldownStore
from product_intel.known_brands import build_known_brands
from product_intel.models import StoreConfig
from product_intel.new_product import feed_product
from product_intel.polite_http import PoliteHttp
from product_intel.sitemap import filter_sitemap_urls, rules_for_store

logger = logging.getLogger(__name__)

# One click: never more than this many paid credits across all stores.
MAX_CREDITS_PER_SEARCH = 12
# Documents read from one store: search calls plus product pages or sitemaps.
MAX_READS_PER_STORE = 6
MAX_PRODUCTS_PER_STORE = 3
MAX_SUGGESTIONS_PER_STORE = 3
MAX_SITEMAPS = 3
SEARCH_DEADLINE_SEC = 420.0
# Only trims obvious noise from the list a person reads. Not a matching rule.
MIN_NAME_SCORE = 0.5

# robots.txt of these stores disallows their search. They are never requested.
SEARCH_BLOCKED = {
    "orionxoxo.lk": "Not searched: this store's robots.txt does not allow search.",
}

FOUND = "found"
NONE = "none"
MATCHED = "already_matched"
SKIPPED = "skipped"
BLOCKED = check_reads.BLOCKED
FAILED = check_reads.FAILED
GOOD = {FOUND, NONE, MATCHED, SKIPPED}

_SIZE = re.compile(r"\b\d+(?:\.\d+)?\s*(?:ml|l|g|kg|oz|fl\.?\s*oz|pcs?|pieces?)\b", re.I)
_BRACKETS = re.compile(r"\([^)]*\)|\[[^\]]*\]")


# -------------------------------------------------------------------- budget ----


class CreditCap:
    """The paid requests one search may make, shared by its store threads."""

    def __init__(self, limit: int):
        self.limit = limit
        self.used = 0
        self._lock = threading.Lock()

    @property
    def left(self) -> int:
        return self.limit - self.used

    def take(self) -> bool:
        with self._lock:
            if self.used >= self.limit:
                return False
            self.used += 1
            return True


class CappedTransport:
    """A Bright Data transport that also stops at the per-search cap."""

    def __init__(self, inner: bd.BrightDataTransport, cap: CreditCap):
        self.inner = inner
        self.cap = cap

    @property
    def active(self) -> bool:
        return self.inner.active

    def activate(self, reason: str) -> None:
        self.inner.activate(reason)

    def can_switch(self, response: Any) -> bool:
        return self.inner.can_switch(response)

    def can_spend(self) -> bool:
        return self.cap.left > 0 and self.inner.can_spend()

    def spend_refusal_note(self) -> str:
        if self.cap.left <= 0:
            return "this search reached its Bright Data limit"
        return self.inner.spend_refusal_note()

    def fetch_document(self, url: str, decode: Callable[[str], Any]) -> bd.PageResult:
        if not self.cap.take():
            return bd.PageResult(failure=bd.REASON_BUDGET, message=self.spend_refusal_note())
        return self.inner.fetch_document(url, decode)

    def close(self) -> None:
        self.inner.close()


# ------------------------------------------------------------------- queries ----


def query_words(title: str) -> list[str]:
    """Our title without sizes and bracketed notes, as words."""
    text = _BRACKETS.sub(" ", _SIZE.sub(" ", str(title or "")))
    return [word for word in re.split(r"[^\w%+&'.-]+", text) if re.search(r"\w", word)]


def _queries(title: str, lengths: tuple[int, ...]) -> list[str]:
    words = query_words(title)
    out: list[str] = []
    for length in lengths:
        query = " ".join(words[:length])
        if query and query not in out:
            out.append(query)
    return out


def _name_score(variants: list[dict], title: str) -> float:
    theirs = {"title": title}
    return max(matching._name_score(ours, theirs) for ours in variants)  # noqa: SLF001


# ------------------------------------------------------------------- reading ----


class _Stop(Exception):
    def __init__(self, status: str, message: str):
        self.status = status
        self.message = message


class _StoreSearch:
    """One store's reads. Collects offer rows shaped as that store's scan."""

    def __init__(self, store: StoreConfig, client: PoliteHttp, transport: Any, saved: list[dict],
                 variants: list[dict], stop_check: Callable[[], bool]):
        self.store = store
        self.client = client
        self.transport = transport
        self.saved = saved
        self.variants = variants
        self.stop_check = stop_check
        self.reads = 0
        self.problem: tuple[str, str] | None = None

    def read(self, url: str, decode: Callable[[str], Any]) -> Any:
        """The document, or None for a page that is gone. Raises when the store
        cannot be read, so a failure is never reported as "nothing found"."""
        if self.reads >= MAX_READS_PER_STORE or self.stop_check():
            return None
        self.reads += 1
        result = check_reads.read_document(self.client, self.transport, url, decode)
        if result.status == check_reads.PRICE_READ:
            return result.document
        if result.status == check_reads.GONE:
            return None
        raise _Stop(result.status, result.message or "the store could not be read")

    def product(self, url: str, decode: Callable[[str], Any]) -> Any:
        """Like ``read``, but one bad product page does not lose the others."""
        try:
            return self.read(url, decode)
        except _Stop as stop:
            self.problem = (stop.status, stop.message)
            if stop.status == BLOCKED:
                self.reads = MAX_READS_PER_STORE
            return None

    def saved_rows(self, column: str, value: str) -> list[dict]:
        return [row for row in self.saved if str(row.get(column) or "") == value]

    def shopify(self, title: str) -> list[dict]:
        base = (self.store.feed_origin or self.store.base_url).rstrip("/")
        hits: list[dict] = []
        for query in _queries(title, (8, 3)):
            params = urlencode({"q": query, "resources[type]": "product", "resources[limit]": 10})
            found = self.read(f"{base}/search/suggest.json?{params}", check_reads.decode_search_json)
            hits = [item for item in found or [] if item.get("handle") and item.get("title")]
            if hits:
                break
        rows: list[dict] = []
        for item in self.ranked(hits, "title"):
            handle = str(item["handle"])
            known = self.saved_rows("handle", handle)
            if known:
                rows.extend(known)
                continue
            document = self.product(
                check_reads.shopify_url(self.store, handle), check_reads.decode_product_js
            )
            if document is None:
                continue
            product = feed_product(document)
            for variant in product["variants"]:
                # products.json carries no barcode, so a scan would erase one
                # saved from .js and re-open the match. Save what a scan saves.
                variant.pop("barcode", None)
                rows.append(shopify._variant_row(self.store, product, variant))  # noqa: SLF001
        return rows

    def woo(self, title: str) -> list[dict]:
        base = self.store.base_url.rstrip("/")
        api = f"{base}/wp-json/wc/store/v1/products"
        hits: list[dict] = []
        for query in _queries(title, (5, 3, 2)):
            params = urlencode({"search": query, "per_page": 10}, quote_via=quote)
            hits = self.read(f"{api}?{params}", check_reads.decode_woo_list) or []
            if hits:
                break
        rows: list[dict] = []
        for item in self.ranked(hits, "name"):
            known = self.saved_rows("external_product_id", str(item["id"]))
            if known:
                rows.extend(known)
                continue
            variations = [
                str(v["id"]) for v in item.get("variations") or []
                if isinstance(v, dict) and v.get("id")
            ]
            if not variations:
                if isinstance(item.get("prices"), dict):
                    rows.append(woocommerce._offer_row(self.store, item))  # noqa: SLF001
                continue
            for variation_id in variations:
                variation = self.product(f"{api}/{variation_id}", check_reads.decode_woo_item)
                if variation is None:
                    continue
                variation.setdefault("name", item.get("name"))
                rows.append(
                    woocommerce._offer_row(self.store, variation, variant=variation, parent=item)  # noqa: SLF001
                )
        return rows

    def custom(self, title: str) -> list[dict]:
        module = module_for(self.store.domain)
        rules = rules_for_store(self.store)
        if rules is None:
            raise _Stop(SKIPPED, "Not searched: this store has no search.")
        base = self.store.base_url.rstrip("/") + "/"
        allowed, reason = self.client.robots_allowed(base + custom_base.SITEMAP_CANDIDATES[0])
        if not allowed:
            raise _Stop(FAILED, reason or "not allowed by robots.txt")
        urls, _stats, errors, blocked = custom_base.collect_sitemap_urls(
            self.client, base, max_sitemaps=MAX_SITEMAPS
        )
        if blocked:
            raise _Stop(BLOCKED, "rate limited")
        if not urls:
            raise _Stop(FAILED, str((errors or [{}])[0].get("message") or "no sitemap"))
        kept, _removed, _total = filter_sitemap_urls(urls, rules)
        # The slug is the only title a sitemap gives.
        pages = [
            {"url": url, "title": urlsplit(url).path.rstrip("/").rsplit("/", 1)[-1].replace("-", " ")}
            for url in kept
        ]
        rows: list[dict] = []
        for page in self.ranked(pages, "title"):
            known = self.saved_rows("source_url", page["url"])
            if known:
                rows.extend(known)
                continue
            found = self.product(
                page["url"], check_reads.html_decoder(module.PARSER, page["url"], self.store)
            )
            rows.extend(found or [])
        return rows

    def ranked(self, items: list[dict], key: str) -> list[dict]:
        """The few results worth reading: best name first, and never a matched one."""
        scored = [(_name_score(self.variants, str(item.get(key) or "")), item) for item in items]
        scored = [pair for pair in scored if pair[0] >= MIN_NAME_SCORE]
        scored.sort(key=lambda pair: -pair[0])
        return [item for _score, item in scored[:MAX_PRODUCTS_PER_STORE]]


def search_one_store(
    store: StoreConfig,
    product: dict,
    variants: list[dict],
    saved: list[dict],
    *,
    db: Any,
    cap: CreditCap,
    stop_check: Callable[[], bool],
    client: PoliteHttp | None = None,
    transport_options: dict | None = None,
) -> tuple[list[dict], str, str | None]:
    """(offer rows, status, message). Reads only; writes nothing."""
    if store.domain in SEARCH_BLOCKED:
        return [], SKIPPED, SEARCH_BLOCKED[store.domain]
    own_client = client or PoliteHttp(
        timeout_sec=checks.REQUEST_TIMEOUT_SEC,
        rate_limit_budget_sec=checks.RATE_LIMIT_WAIT_SEC,
        host_cooldowns=DbHostCooldownStore(db),
        stop_check=stop_check,
    )
    transport = check_reads.transport_for(
        store, own_client, db=db, stop_check=stop_check, **(transport_options or {})
    )
    capped = CappedTransport(transport, cap) if transport is not None else None
    search = _StoreSearch(store, own_client, capped, saved, variants, stop_check)
    title = str(product.get("title") or "")
    try:
        if store.extraction_route.startswith("shopify_feed"):
            rows = search.shopify(title)
        elif store.extraction_route.startswith("woo"):
            rows = search.woo(title)
        else:
            rows = search.custom(title)
    except _Stop as stop:
        return [], stop.status, stop.message
    finally:
        if capped is not None:
            capped.close()
        if client is None:
            own_client.close()
    if not rows and search.problem:
        return [], search.problem[0], search.problem[1]
    return rows, FOUND, None


# ---------------------------------------------------------------- suggesting ----


def _offer_key(row: dict) -> tuple[str, str]:
    return (str(row.get("external_product_id") or ""), str(row.get("variant_key") or ""))


def _stored_offer(row: dict, store_id: str, known_brands: list) -> dict:
    """The offers row a scan would write for this listing, with no scan."""
    from product_intel.worker import _offer_db_record

    record = _offer_db_record(
        store_id=store_id,
        scan={"id": None, "scope": None},
        row=row,
        observed_at=checks._now(),  # noqa: SLF001
        first_seen_scan_id=None,
        known_brands=known_brands,
    )
    # The column holds three decimals; the evidence must be made from what a scan
    # will read back.
    if record.get("size_value") is not None:
        record["size_value"] = round(float(record["size_value"]), 3)
    return record


def pair_for(ours: dict, theirs: dict) -> dict:
    """The pair as the matcher sees it, for a person to decide.

    A pair the matcher would not propose still needs its evidence recorded, built
    by the same function.
    """
    candidate = matching.build_candidate(ours, theirs)
    if candidate is not None:
        return {
            key: candidate.get(key)
            for key in ("evidence", "evidence_hash", "confidence", "reason", "decision_detail")
        }
    score = matching._name_score(ours, theirs)  # noqa: SLF001
    evidence = matching._evidence(  # noqa: SLF001
        ours,
        theirs,
        edition=matching.edition_relation(ours, theirs),
        size_state=matching.size_agreement(ours, theirs),
        score=score,
        number_state=matching._numbers_state(ours, theirs),  # noqa: SLF001
        form_conflict=matching.form_conflict_for(ours, theirs),
    )
    return {
        "evidence": evidence,
        "evidence_hash": matching.evidence_hash(evidence),
        "confidence": "name_weak",
        "reason": "weak_name",
        "decision_detail": None,
    }


def suggestions_for(
    rows: list[dict],
    *,
    store_id: str,
    product_id: str,
    variants: list[dict],
    saved: list[dict],
    excluded: set[tuple[str, str]],
    known_brands: list,
) -> list[dict]:
    """One suggestion per listing, paired with the size of ours it fits best."""
    existing = {_offer_key(row): row for row in saved}
    best: dict[tuple[str, str], dict] = {}
    for row in rows:
        key = _offer_key(row)
        if not key[0] or key in excluded or key in best:
            continue
        # A listing a scan already saved is used as stored, never rewritten.
        offer = existing.get(key) or _stored_offer(row, store_id, known_brands)
        brand = matching._brand(offer)  # noqa: SLF001
        ranked = []
        for ours in variants:
            our_brand = matching._brand(ours)  # noqa: SLF001
            if brand and our_brand and brand != our_brand:
                continue
            score = matching._name_score(ours, offer)  # noqa: SLF001
            if score < MIN_NAME_SCORE:
                continue
            fits = matching.size_agreement(ours, offer) is not False
            ranked.append((fits, score, str(ours["id"]), ours))
        if not ranked:
            continue
        _fits, score, variant_id, ours = max(ranked, key=lambda item: item[:3])
        best[key] = {
            "own_product_id": product_id,
            "own_variant_id": variant_id,
            "store_id": store_id,
            "external_product_id": key[0],
            "variant_key": key[1],
            "offer": offer,
            "pair": pair_for(ours, offer),
            "score": round(score, 4),
            "flags": suspect_flags(ours, offer),
        }
    ordered = sorted(best.values(), key=lambda item: (bool(item["flags"]), -item["score"]))
    return ordered[:MAX_SUGGESTIONS_PER_STORE]


# ------------------------------------------------------------------- running ----


def _final_status(entries: list[dict]) -> str:
    statuses = [entry["status"] for entry in entries]
    if all(status in GOOD for status in statuses):
        return "complete"
    return "partial" if any(status in {FOUND, NONE} for status in statuses) else "failed"


def credit_limit_for(job: dict, default: int) -> int:
    """A bulk (bootstrap) search is direct-only: it never spends Bright Data credits."""
    marked = any(isinstance(entry, dict) and entry.get("bootstrap") for entry in (job.get("stores") or []))
    return 0 if marked else default


def run_search(
    job: dict,
    *,
    db: Any,
    db_factory: Callable[[], Any] | None = None,
    searcher: Callable[..., tuple] = search_one_store,
    deadline_sec: float = SEARCH_DEADLINE_SEC,
    credit_limit: int = MAX_CREDITS_PER_SEARCH,
) -> str:
    search_id = str(job["id"])
    product_id = str(job["own_product_id"])
    credit_limit = credit_limit_for(job, credit_limit)
    factory = db_factory or checks._new_db  # noqa: SLF001
    deadline = time.monotonic() + deadline_sec

    def stop_check() -> bool:
        return time.monotonic() >= deadline

    products = repo.select_all(
        repo.OWN_PRODUCTS, select=checks.PRODUCT_COLUMNS, filters=(("id", [product_id]),), db=db
    )
    if not products:
        raise ValueError("product not found")
    product = products[0]
    own_variants = repo.list_own_variants(db=db)
    variants = [row for row in own_variants if str(row.get("own_product_id")) == product_id]
    if not variants:
        raise ValueError("product has no variants")
    known_brands = build_known_brands(own_variants)

    matches = repo.select_all(
        repo.MATCHES,
        select="id,own_variant_id,store_id,offer_id,state",
        filters=(("own_variant_id", [str(row["id"]) for row in variants]),),
        db=db,
    )
    matched_stores = {
        str(row["store_id"]) for row in matches if row.get("state") in checks.SHOWN_MATCH_STATES
    }
    # Every listing a person or a scan has already paired with this product, in
    # any state, and every suggestion already decided: none comes back.
    seen_offers = sorted({str(row["offer_id"]) for row in matches})
    excluded: dict[str, set] = {}
    if seen_offers:
        for row in repo.select_all(
            repo.OFFERS,
            select="id,store_id,external_product_id,variant_key",
            filters=(("id", seen_offers),),
            db=db,
        ):
            excluded.setdefault(str(row["store_id"]), set()).add(_offer_key(row))
    for row in repo.select_all(
        repo.SUGGESTIONS,
        select="id,store_id,external_product_id,variant_key,status",
        filters=(("own_product_id", [product_id]),),
        db=db,
    ):
        if row.get("status") != "suggested":
            excluded.setdefault(str(row["store_id"]), set()).add(_offer_key(row))

    stores = [
        StoreConfig.from_row(row) for row in repo.list_stores(db=db) if not row.get("is_own")
    ]
    entries = {
        store.id: {
            "store_id": store.id,
            "domain": store.domain,
            "status": MATCHED if store.id in matched_stores else "queued",
            "message": None,
            "found": 0,
        }
        for store in sorted(stores, key=lambda item: item.domain)
    }
    ordered = list(entries.values())
    repo.update_search(search_id, {"stores": ordered}, db=db)
    cap = CreditCap(credit_limit)
    pending = [store for store in stores if entries[store.id]["status"] == "queued"]

    def one(store: StoreConfig) -> tuple:
        store_db = factory()
        saved = repo.list_offers_for_store(store.id, db=store_db)
        rows, status, message = searcher(
            store, product, variants, saved, db=store_db, cap=cap, stop_check=stop_check
        )
        return saved, rows, status, message

    with ThreadPoolExecutor(max_workers=max(1, min(6, len(pending)))) as pool:
        futures = {pool.submit(one, store): store for store in pending}
        for future in as_completed(futures):
            store = futures[future]
            entry = entries[store.id]
            try:
                saved, rows, status, message = future.result()
                if status == FOUND:
                    found = suggestions_for(
                        rows,
                        store_id=store.id,
                        product_id=product_id,
                        variants=variants,
                        saved=saved,
                        excluded=excluded.get(store.id, set()),
                        known_brands=known_brands + build_known_brands(saved),
                    )
                    now = checks._now()  # noqa: SLF001
                    repo.upsert_suggestions(
                        [
                            {**item, "search_id": search_id, "status": "suggested", "updated_at": now}
                            for item in found
                        ],
                        db=db,
                    )
                    entry["found"] = len(found)
                    status = FOUND if found else NONE
                entry["status"], entry["message"] = status, message
            except Exception:  # noqa: BLE001 - one store never fails the others
                logger.exception("search failed for %s", store.domain)
                entry["status"], entry["message"] = FAILED, "the search failed"
            repo.update_search(search_id, {"stores": ordered, "credits_used": cap.used}, db=db)

    status = _final_status(ordered)
    repo.update_search(
        search_id,
        {"status": status, "stores": ordered, "credits_used": cap.used,
         "finished_at": checks._now()},  # noqa: SLF001
        db=db,
    )
    return status


def process_next_search(
    worker_id: str, *, db: Any, db_factory: Callable[[], Any] | None = None
) -> bool:
    """Claim and run one queued search. False when there was none."""
    cutoff = datetime.now(timezone.utc) - timedelta(seconds=checks.STALE_AFTER_SEC)
    repo.close_stale_searches(cutoff.isoformat(), db=db)
    job = repo.claim_next_search(worker_id, db=db)
    if not job:
        return False
    try:
        status = run_search(job, db=db, db_factory=db_factory)
        logger.info("store search %s finished: %s", job["id"], status)
    except Exception as exc:  # noqa: BLE001 - a search never kills the worker
        logger.exception("store search %s failed", job["id"])
        repo.update_search(
            str(job["id"]),
            {"status": "failed", "error_message": type(exc).__name__,
             "finished_at": checks._now()},  # noqa: SLF001
            db=db,
        )
    return True

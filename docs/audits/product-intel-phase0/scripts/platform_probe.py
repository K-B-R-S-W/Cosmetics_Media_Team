"""Step B2/B3 — polite platform detection and ground-truth product counts.

This is our OWN direct HTTP traffic, so the rules are strict and are enforced in code,
not by convention:

  * ``robots.txt`` is fetched first and consulted before every other path. A disallowed
    path is never requested and the refusal is recorded as a finding.
  * at most ONE request per second per domain, measured on a per-host clock;
  * a descriptive User-Agent that names the operator;
  * a hard stop on CAPTCHA, 403 or 429: the domain is abandoned for the rest of the run
    and the block is a recorded finding. No proxy, no retry-with-a-different-identity,
    no evasion of any kind.

What it produces for Phase 0:
  * a platform guess with the concrete evidence and a confidence level;
  * whether a sitemap exists and an approximate product-URL count from it;
  * for Shopify stores whose robots.txt allows it, the REAL product count by paginating
    the public ``/products.json`` endpoint. That number is the ground truth actor
    coverage is measured against in Step D.

Raw HTML is written OUTSIDE the repository (``E:\\product-intel-phase0-raw``) because it
is large; only the summary JSON is committed.

Run:
    python scripts/platform_probe.py [--domains a.lk,b.lk] [--out data/platform_probe.json]

No token is read, printed or written. No Apify actor is called.
"""

from __future__ import annotations

import argparse
import gzip
import json
import re
import time
import urllib.error
import urllib.request
import urllib.robotparser
import zlib
from dataclasses import dataclass, field
from pathlib import Path
from urllib.parse import urlparse

USER_AGENT = (
    "CosmeticsLK-ProductIntelAudit/0.1 "
    "(+https://cosmetics.lk; Phase 0 competitor platform detection; ops@cosmetics.lk)"
)

# One request per second per domain, measured per host.
MIN_INTERVAL_SEC = 1.0
REQUEST_TIMEOUT_SEC = 25
MAX_REDIRECTS = 5

PROBE_ROOT = Path(r"E:\product-intel-phase0-raw")
AUDIT_ROOT = Path(__file__).resolve().parent.parent

# Markers that identify a storefront platform from response headers or HTML.
PLATFORM_MARKERS = {
    "shopify": (
        "cdn.shopify.com", "Shopify.theme", "shopify-section", "myshopify.com",
        "/cdn/shop/", "shopify-payment-button",
    ),
    "woocommerce": ("woocommerce", "wp-content/plugins/woocommerce", "wc-ajax"),
    "magento": ("/static/version", "Magento_", "mage/cookies", "mage-init"),
    "bigcommerce": ("cdn11.bigcommerce.com", "bigcommerce.com/s-"),
    "wix": ("static.wixstatic.com", "wix-image", "_wixCIDX"),
    "squarespace": ("static1.squarespace.com", "squarespace-cdn.com"),
    "opencart": ("catalog/view/theme", "index.php?route=product"),
}

# Server/framework hints that identify a custom or headless storefront build. These are
# weaker evidence than a platform marker, so they only produce a "custom-*" guess.
SERVER_HINTS = {
    "nextjs": ("x-powered-by: next.js", '_next/static'),
    "litespeed-php": ("server: litespeed",),
    "apache-php": ("server: apache",),
}

# Only unambiguous challenge markers. A bare "captcha" is NOT one: Shopify ships a
# legitimate `captcha-bootstrap` script for its own contact forms, which made the first
# run of this probe report a false CAPTCHA on cosmetics.lk.
CAPTCHA_MARKERS = (
    "just a moment",
    "attention required",
    "cf-chl",
    "checking your browser",
    "enable javascript and cookies to continue",
    "ddos protection",
    "captcha-delivery.com",
    "px-captcha",
)

BLOCK_STATUSES = {403, 429}


@dataclass
class HostClock:
    """Per-domain throttle so we never exceed one request per second per domain."""

    last: dict[str, float] = field(default_factory=dict)

    def wait(self, host: str) -> None:
        previous = self.last.get(host)
        if previous is not None:
            elapsed = time.monotonic() - previous
            remaining = MIN_INTERVAL_SEC - elapsed
            if remaining > 0:
                time.sleep(remaining)
        self.last[host] = time.monotonic()


@dataclass
class Blog:
    """Accumulated evidence and refusals for one domain."""

    domain: str
    requests: int = 0
    blocked: bool = False
    block_reason: str | None = None
    robots_fetched: bool = False
    robots_allowed: dict[str, bool] = field(default_factory=dict)
    refused_by_robots: list[str] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)

    def refuse(self, path: str) -> None:
        self.refused_by_robots.append(path)

    def block(self, reason: str) -> None:
        self.blocked = True
        self.block_reason = self.block_reason or reason


class PoliteFetcher:
    """A fetcher that obeys robots.txt, throttles per domain and stops on a block."""

    def __init__(self) -> None:
        self.clock = HostClock()
        self.robots: dict[str, urllib.robotparser.RobotFileParser | None] = {}
        self.blogs: dict[str, Blog] = {}

    def blog(self, domain: str) -> Blog:
        return self.blogs.setdefault(domain, Blog(domain=domain))

    def _open(self, url: str) -> tuple[int, dict, bytes, str]:
        request = urllib.request.Request(
            url,
            headers={
                "User-Agent": USER_AGENT,
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "Accept-Language": "en-US,en;q=0.9",
                # Explicitly decline compression: it keeps the body readable for the
                # markers we look for without adding a decompression dependency.
                "Accept-Encoding": "identity",
            },
        )
        with urllib.request.urlopen(request, timeout=REQUEST_TIMEOUT_SEC) as response:
            body = response.read()
            encoding = (response.headers.get("Content-Encoding") or "").lower()
            if encoding == "gzip":
                body = gzip.decompress(body)
            elif encoding == "deflate":
                body = zlib.decompress(body)
            return response.status, dict(response.headers), body, response.geturl()

    def robots_for(self, domain: str) -> urllib.robotparser.RobotFileParser | None:
        if domain in self.robots:
            return self.robots[domain]
        blog = self.blog(domain)
        parser = urllib.robotparser.RobotFileParser()
        url = f"https://{domain}/robots.txt"
        blog.requests += 1
        self.clock.wait(domain)
        try:
            status, headers, body, _ = self._open(url)
        except urllib.error.HTTPError as exc:
            if exc.code in BLOCK_STATUSES:
                blog.block(f"robots.txt returned HTTP {exc.code}")
            blog.robots_fetched = False
            self.robots[domain] = None
            return None
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            blog.errors.append(f"robots.txt: {type(exc).__name__}")
            self.robots[domain] = None
            return None
        text = body.decode("utf-8", "replace")
        parser.parse(text.splitlines())
        parser.modified()
        blog.robots_fetched = True
        self.robots[domain] = parser
        return parser

    def allowed(self, url: str) -> bool:
        parsed = urlparse(url)
        domain = parsed.netloc.lower().removeprefix("www.")
        blog = self.blog(domain)
        if blog.blocked:
            return False
        parser = self.robots_for(domain)
        if parser is None:
            # No robots.txt reachable: treat as allowed but record that we could not read it.
            return True
        character = parser.can_fetch(USER_AGENT, url)
        blog.robots_allowed[parsed.path or "/"] = bool(character)
        if not character:
            blog.refuse(parsed.path or "/")
        return bool(character)

    def get(self, url: str, *, block_on_403: bool = True) -> tuple[int, dict, bytes, str] | None:
        """Fetch a URL only when robots allows it and the domain is not blocked.

        ``block_on_403=False`` is used for ONE optional endpoint (the Shopify
        products.json ground-truth read): a storefront may answer 403 there while its
        normal HTML is perfectly crawlable, so that refusal is recorded against the
        endpoint instead of marking the whole domain blocked.
        """
        parsed = urlparse(url)
        domain = parsed.netloc.lower().removeprefix("www.")
        blog = self.blog(domain)
        if blog.blocked:
            return None
        if not self.allowed(url):
            return None
        blog.requests += 1
        self.clock.wait(domain)
        try:
            result = self._open(url)
        except urllib.error.HTTPError as exc:
            if exc.code in BLOCK_STATUSES and block_on_403:
                blog.block(f"HTTP {exc.code} on {parsed.path or '/'}")
            else:
                blog.errors.append(f"HTTP {exc.code} on {parsed.path or '/'}")
            return None
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            blog.errors.append(f"{type(exc).__name__} on {parsed.path or '/'}")
            return None
        status, headers, body, final_url = result
        if status in BLOCK_STATUSES and block_on_403:
            blog.block(f"HTTP {status} on {parsed.path or '/'}")
            return None
        if status in BLOCK_STATUSES:
            blog.errors.append(f"HTTP {status} on {parsed.path or '/'}")
            return None
        return status, headers, body, final_url


def detect_platform(headers: dict, html: str) -> tuple[str, list[str], str]:
    """(best platform guess, the concrete evidence, confidence level).

    The confidence is returned rather than recomputed by the caller: this function is
    the only place that knows WHY a platform was chosen, and a caller guessing from the
    length of the evidence list reported "medium" for a store detected from a single
    authoritative response header.
    """
    lowered_html = html.lower()
    evidence: list[str] = []
    scores: dict[str, int] = {}

    header_blob = " ".join(f"{k.lower()}: {v}" for k, v in headers.items()).lower()
    if "x-shopify" in header_blob or "x-shopid" in header_blob:
        scores["shopify"] = scores.get("shopify", 0) + 4
        evidence.append("response header x-shopify*/x-shopid")
    # cosmetics.lk answers `powered-by: Shopify`, which is the strongest single signal.
    if "powered-by: shopify" in header_blob:
        scores["shopify"] = scores.get("shopify", 0) + 4
        evidence.append("response header powered-by: Shopify")

    for platform, markers in PLATFORM_MARKERS.items():
        for marker in markers:
            if marker.lower() in lowered_html:
                scores[platform] = scores.get(platform, 0) + 2
                evidence.append(f"html contains {marker!r}")
                break

    if not scores:
        # No known platform: record what the server does say, so the report can state
        # "custom build" with evidence instead of an unexplained "unknown".
        for hint, needles in SERVER_HINTS.items():
            if any(needle in header_blob or needle in lowered_html for needle in needles):
                evidence.append(f"server/framework hint: {hint}")
        return ("custom-storefront" if evidence else "unknown"), evidence, (
            "medium" if evidence else "none"
        )

    best = max(scores, key=lambda name: scores[name])
    # A score of 4+ comes only from an authoritative response header; 2 is a body marker.
    confidence = "high" if scores[best] >= 4 else "medium"
    return best, evidence + [f"score {scores[best]} for {best}"], confidence


def looks_like_captcha(html: str) -> bool:
    lowered = html.lower()
    return any(marker in lowered for marker in CAPTCHA_MARKERS)


def _sitemap_urls(robots_text: str, domain: str) -> list[str]:
    urls = []
    for line in robots_text.splitlines():
        if line.lower().startswith("sitemap:"):
            value = line.split(":", 1)[1].strip()
            if value:
                urls.append(value)
    if not urls:
        urls.append(f"https://{domain}/sitemap.xml")
    return urls


PRODUCT_PATH_RE = re.compile(r"/products?/", re.I)

# Storefronts that are not Shopify still have a product URL shape. The pattern is
# applied to the PATH only, so a query string never decides the result.
EXTRA_PRODUCT_PATH_RES = (
    re.compile(r"/product-details/", re.I),  # watsans.lk (custom Next/newgen build)
    re.compile(r"/product/", re.I),          # WooCommerce / custom PHP
)

# Shopify publishes a localized mirror of every sitemap under a locale prefix
# (`/si/`, `/ta/`, ...). Counting those too doubled every Shopify store's product
# count, so the same product appeared as two scan targets. A locale-mirrored URL is
# deduplicated by its path with the locale segment removed.
LOCALE_SEGMENTS = {
    "si", "ta", "en", "fr", "de", "es", "it", "pt", "nl", "ar", "hi", "ja",
    "ko", "zh", "th", "vi", "id", "ms", "ru", "tr",
}


def _product_key(url: str) -> str | None:
    """The product identity of a URL, ignoring host, locale mirror and query string.

    Returns None when the URL is not a product URL. Used to count DISTINCT products
    instead of distinct URLs: Shopify's localized mirror would otherwise count twice.
    """
    parsed = urlparse(url)
    path = parsed.path
    lowered = path.lower()
    is_product = bool(PRODUCT_PATH_RE.search(lowered)) or any(
        pattern.search(lowered) for pattern in EXTRA_PRODUCT_PATH_RES
    )
    if not is_product:
        return None
    segments = [segment for segment in path.split("/") if segment]
    # Drop ONE leading locale segment (``/si/products/x`` -> ``/products/x``).
    if segments and segments[0].lower() in LOCALE_SEGMENTS:
        segments = segments[1:]
    return "/" + "/".join(segments).lower()


def _loc_urls(xml: str) -> list[str]:
    """Every <loc> value, with the CDATA wrappers WooCommerce emits stripped off.

    A first run counted zero product URLs on realcosmetics.lk because every loc is
    ``<![CDATA[https://...]]>``: the URL test was matching the CDATA prefix, not the path.
    """
    locations = re.findall(r"<loc>\s*(.*?)\s*</loc>", xml, flags=re.S | re.I)
    cleaned = []
    for loc in locations:
        value = loc.strip()
        if value.startswith("<![CDATA["):
            value = value[len("<![CDATA["):]
        if value.endswith("]]>"):
            value = value[: -len("]]>")]
        value = value.strip()
        if value:
            cleaned.append(value)
    return cleaned


def count_product_urls(xml: str) -> tuple[int, set[str]]:
    """(raw product-URL count, distinct product keys) in one sitemap document."""
    keys = set()
    raw = 0
    for loc in _loc_urls(xml):
        key = _product_key(loc)
        if key is not None:
            raw += 1
            keys.add(key)
    return raw, keys


def sitemap_children(xml: str) -> list[str]:
    """Child sitemap URLs when the document is a sitemap index."""
    if "<sitemapindex" not in xml.lower():
        return []
    return _loc_urls(xml)


def walk_sitemaps(fetcher: PoliteFetcher, domain: str, robots_text: str) -> dict:
    """Follow the sitemap index and count DISTINCT product URLs across child sitemaps."""
    result = {
        "sitemap_found": False,
        "sitemap_files_read": 0,
        "product_url_count": 0,
        "product_url_count_raw": 0,
        "child_sitemaps": [],
        "sitemap_refused_by_robots": [],
        "notes": [],
    }
    queue = _sitemap_urls(robots_text, domain)
    seen: set[str] = set()
    product_keys: set[str] = set()
    # A bounded walk: a large store can have hundreds of child sitemaps, and Phase 0
    # only needs an approximation plus an exact number where the JSON endpoint exists.
    budget = 60
    while queue and budget > 0:
        url = queue.pop(0)
        if url in seen:
            continue
        seen.add(url)
        page = fetcher.get(url)
        budget -= 1
        if page is None:
            blog = fetcher.blog(domain)
            if any(url.endswith(path) for path in blog.refused_by_robots):
                result["sitemap_refused_by_robots"].append(url)
            continue
        _status, _headers, body, _final = page
        text = body.decode("utf-8", "replace")
        result["sitemap_found"] = True
        result["sitemap_files_read"] += 1
        children = sitemap_children(text)
        if children:
            result["child_sitemaps"].append({"url": url, "children": len(children)})
            queue.extend(children)
        else:
            raw, keys = count_product_urls(text)
            result["product_url_count_raw"] += raw
            product_keys |= keys
    result["product_url_count"] = len(product_keys)
    if queue:
        result["notes"].append(f"sitemap walk stopped at the {budget}-request budget")
    return result


def shopify_product_count(fetcher: PoliteFetcher, domain: str, budget: int = 200) -> dict:
    """The REAL product count by paginating the public JSON, if robots allows it.

    ``/products.json`` is the same public catalogue endpoint a browser uses. It is only
    read when robots.txt permits the path, one page per second, and the walk stops at
    the first error so a rate limit is never hammered.
    """
    result = {
        "attempted": True,
        "allowed_by_robots": False,
        "products": None,
        "pages": 0,
        "stopped_reason": None,
        "first_product_handle": None,
        "endpoint_blocked": None,
    }
    probe_url = f"https://{domain}/products.json?limit=1"
    if not fetcher.allowed(probe_url):
        result["allowed_by_robots"] = False
        result["stopped_reason"] = "disallowed by robots.txt"
        return result
    result["allowed_by_robots"] = True

    total = 0
    page = 1
    while page <= budget:
        url = f"https://{domain}/products.json?limit=250&page={page}"
        # block_on_403=False: a 403 here blocks only this optional endpoint. The
        # storefront HTML is still crawlable; cosmetics.lk itself answers 403 on
        # products.json while serving a normal 1.4 MB homepage.
        fetched = fetcher.get(url, block_on_403=False)
        if fetched is None:
            result["stopped_reason"] = "fetch refused (robots, block or transport error)"
            if any("products.json" in error for error in fetcher.blog(domain).errors):
                result["endpoint_blocked"] = "the store refuses /products.json"
            if total == 0:
                result["products"] = None
                return result
            break
        _status, _headers, body, _final = fetched
        try:
            payload = json.loads(body.decode("utf-8", "replace"))
        except ValueError:
            result["stopped_reason"] = "response was not JSON (the endpoint is probably disabled)"
            break
        products = payload.get("products") if isinstance(payload, dict) else None
        if not isinstance(products, list):
            result["stopped_reason"] = "response had no 'products' array"
            break
        if page == 1 and products:
            result["first_product_handle"] = products[0].get("handle")
        total += len(products)
        result["pages"] = page
        if len(products) < 250:
            result["stopped_reason"] = "reached the last page"
            break
        page += 1
    else:
        result["stopped_reason"] = f"stopped at the {budget}-page budget"
    result["products"] = total
    return result


def woocommerce_store_api_probe(
    fetcher: PoliteFetcher, domain: str, budget_pages: int = 40
) -> dict:
    """The public WooCommerce Store API, if the store exposes it.

    ``/wp-json/wc/store/v1/products`` is unauthenticated on WooCommerce 4.4+, so it is a
    far cheaper ground-truth route than the HTML sitemap when it is reachable. Many
    stores disable it, which is why the result is recorded rather than assumed.
    """
    result = {
        "attempted": True,
        "reachable": False,
        "products": None,
        "pages": 0,
        "total_header": None,
        "stopped_reason": None,
    }
    probe_url = f"https://{domain}/wp-json/wc/store/v1/products?per_page=1"
    if not fetcher.allowed(probe_url):
        result["stopped_reason"] = "disallowed by robots.txt"
        return result

    total = 0
    page = 1
    while page <= budget_pages:
        fetched = fetcher.get(
            f"https://{domain}/wp-json/wc/store/v1/products?per_page=100&page={page}",
            block_on_403=False,
        )
        if fetched is None:
            result["stopped_reason"] = "unreachable (403, 404, block or transport error)"
            if total == 0:
                return result
            break
        status, headers, body, _final = fetched
        result["reachable"] = True
        if page == 1:
            for header_name, header_value in headers.items():
                if header_name.lower() == "x-wp-total":
                    result["total_header"] = header_value
        try:
            payload = json.loads(body.decode("utf-8", "replace"))
        except ValueError:
            result["stopped_reason"] = "response was not JSON (the Store API is disabled)"
            result["reachable"] = False
            return result
        if not isinstance(payload, list):
            result["stopped_reason"] = "response was not a product list"
            return result
        total += len(payload)
        result["pages"] = page
        if len(payload) < 100:
            result["stopped_reason"] = "reached the last page"
            break
        page += 1
    else:
        result["stopped_reason"] = f"stopped at the {budget_pages}-page budget"
    result["products"] = total
    return result


def probe_domain(fetcher: PoliteFetcher, domain: str) -> dict:
    """One domain: robots, homepage platform evidence, sitemaps, ground truth."""
    findings: dict = {
        "domain": domain,
        "homepage": None,
        "platform": "unknown",
        "confidence": "none",
        "evidence": [],
        "captcha_detected": False,
        "sitemap": {},
        "shopify_json": {},
        "woocommerce_store_api": {},
    }

    if domain.startswith("lk."):
        pass  # a real host, no special case needed

    blog = fetcher.blog(domain)

    # 1. robots.txt (cached; also proves reachability).
    robots = fetcher.robots_for(domain)
    robots_text = ""
    robots_page = None
    if robots is not None:
        # Re-read the body for the Sitemap: directive; the parser does not expose it.
        robots_page = fetcher.get(f"https://{domain}/robots.txt")
        if robots_page is not None:
            robots_text = robots_page[2].decode("utf-8", "replace")
    findings["robots"] = {
        "fetched": blog.robots_fetched,
        "blocked": blog.blocked,
        "block_reason": blog.block_reason,
    }
    if blog.blocked:
        findings["notes"] = [f"hard stop: {blog.block_reason}"]
        return findings

    # 2. Homepage: platform evidence.
    home = fetcher.get(f"https://{domain}/")
    if home is None:
        findings["notes"] = ["homepage not fetchable"]
        findings["errors"] = blog.errors
        return findings
    status, headers, body, final_url = home
    html = body.decode("utf-8", "replace")
    findings["homepage"] = {
        "status": status,
        "final_url_host": urlparse(final_url).netloc,
        "bytes": len(body),
    }
    if looks_like_captcha(html):
        findings["captcha_detected"] = True
        blog.block("CAPTCHA / challenge page on the homepage")
        findings["notes"] = ["hard stop: CAPTCHA page"]
        return findings

    platform, evidence, confidence = detect_platform(headers, html)
    findings["platform"] = platform
    findings["evidence"] = evidence
    findings["confidence"] = confidence

    # 3. Sitemaps: existence and approximate product-URL count.
    findings["sitemap"] = walk_sitemaps(fetcher, domain, robots_text)

    # 4. Shopify ground truth, only when robots allows it.
    if platform == "shopify":
        findings["shopify_json"] = shopify_product_count(fetcher, domain)
    else:
        findings["shopify_json"] = {"attempted": False, "reason": "not detected as Shopify"}

    # 5. WooCommerce public Store API: a second, cheaper ground-truth route. Only tried
    #    when the store looks like WooCommerce, so no request is wasted elsewhere.
    if platform == "woocommerce":
        findings["woocommerce_store_api"] = woocommerce_store_api_probe(fetcher, domain)
    else:
        findings["woocommerce_store_api"] = {
            "attempted": False, "reason": f"not detected as WooCommerce ({platform})"
        }

    findings["requests"] = blog.requests
    findings["refused_by_robots"] = blog.refused_by_robots
    findings["errors"] = blog.errors
    findings["blocked"] = blog.blocked
    findings["block_reason"] = blog.block_reason
    return findings


def save_raw(domain: str, name: str, body: bytes) -> None:
    """Raw bodies live OUTSIDE git (they are large)."""
    destination = PROBE_ROOT / domain / name
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_bytes(body)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Step B2/B3 polite platform probe")
    parser.add_argument(
        "--domains",
        default="",
        help="comma-separated domains; default reads the registry snapshot",
    )
    parser.add_argument(
        "--out",
        default=str(AUDIT_ROOT / "data" / "platform_probe.json"),
        help="where to write the summary JSON",
    )
    args = parser.parse_args(argv)

    if args.domains.strip():
        domains = [value.strip() for value in args.domains.split(",") if value.strip()]
    else:
        snapshot = json.loads((AUDIT_ROOT / "data" / "registry_snapshot.json").read_text(encoding="utf-8"))
        domains = [entry["domain"] for entry in snapshot["domains"]]

    fetcher = PoliteFetcher()
    results = []
    for index, domain in enumerate(domains, 1):
        print(f"[{index}/{len(domains)}] {domain}")
        try:
            results.append(probe_domain(fetcher, domain))
        except Exception as exc:  # noqa: BLE001 - one bad site must not end the audit
            results.append({"domain": domain, "error": f"{type(exc).__name__}: {exc}"})

    summary = {
        "user_agent": USER_AGENT,
        "min_interval_sec": MIN_INTERVAL_SEC,
        "domains": results,
    }
    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(summary, indent=2, ensure_ascii=False), encoding="utf-8")

    print()
    print(f"{'domain':28} {'platform':18} {'conf':7} {'sitemap':8} {'prodURLs':9} "
          f"{'json':6} {'wcAPI':6} blocked")
    for entry in results:
        sitemap = entry.get("sitemap") or {}
        shop = entry.get("shopify_json") or {}
        woo = entry.get("woocommerce_store_api") or {}
        print(
            f"{entry.get('domain', ''):28} {entry.get('platform', 'ERR')!s:18} "
            f"{entry.get('confidence', '')!s:7} "
            f"{bool(sitemap.get('sitemap_found'))!s:8} "
            f"{sitemap.get('product_url_count', '-')!s:9} "
            f"{(shop.get('products') if shop.get('products') is not None else '-')!s:6} "
            f"{(woo.get('products') if woo.get('products') is not None else '-')!s:6} "
            f"{entry.get('blocked', False)}"
        )
    print(f"\nwrote {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

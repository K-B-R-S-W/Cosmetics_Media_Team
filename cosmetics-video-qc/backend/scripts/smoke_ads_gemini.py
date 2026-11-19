"""One-shot live smoke test for the ads Gemini client (P-ADS-GEMINI-3).

This script is meant to be run by the owner, locally, with the real environment,
BEFORE merging the ads Gemini migration. It makes no database writes by default
and never prints an API key: only the NAME of the variable that resolved.

    cd backend
    python scripts/smoke_ads_gemini.py --check-model   # 0 generation calls
    python scripts/smoke_ads_gemini.py                 # 1 generation call
    python scripts/smoke_ads_gemini.py --matrix        # 3 generation calls
    python scripts/smoke_ads_gemini.py --dry-run       # offline, canned answer

It reuses the production prompt builder, schema and validation from
``intelligence/ads_verdict.py`` and the production client from
``intelligence/gemini_ads_client.py``; nothing about the prompt or schema is
re-implemented here.

Classification of a failure is printed with the exception type and message only
(no stack trace). Exit code 0 means every check passed, 1 a failed check, 2 a
usage/TTY refusal.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import sys
import time
from dataclasses import dataclass, field
from pathlib import Path
from types import SimpleNamespace

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from pydantic import ValidationError  # noqa: E402

from intelligence import gemini_ads_client as ads_client  # noqa: E402
from intelligence.ads_verdict import (  # noqa: E402
    MAX_ACTIONS,
    MAX_ITEM_WORDS,
    MAX_ITEMS,
    MAX_VERDICT_WORDS,
    STAGE,
    VERDICT_MIN_MAX_TOKENS,
    AdsVerdict,
    VerdictRejected,
    build_prompt,
    compact_facts,
    validate_verdict,
)
from worker.cost_router import CostRouter, has_price  # noqa: E402


def synthetic_facts() -> dict:
    """A realistic, synthetic facts payload (no database, no competitor data).

    It is deliberately large enough for the compacted JSON to be in the same
    range as the production payload (roughly 6.4k characters).
    """

    def follower_block(latest, previous, likes=None):
        block = {"latest": latest, "previous": previous, "change_previous": {}}
        if previous:
            block["change_previous"] = {
                "absolute": latest - previous,
                "percent": round((latest - previous) / previous * 100, 1),
            }
        if likes is not None:
            block["likes_total"] = likes
        return block

    def ad_block(active, kept, new, rotated, stopped, avg_days, longest, platforms, variants):
        return {
            "active": active,
            "kept": kept,
            "new": [f"ad-new-{index}" for index in range(new)],
            "rotated_out": [f"ad-rotated-{index}" for index in range(rotated)],
            "stopped": [f"ad-stopped-{index}" for index in range(stopped)],
            "avg_days_running_active": avg_days,
            "longest_running": {"days_running": longest} if longest is not None else None,
            "platforms": platforms,
            "variants": variants,
        }

    def deltas(platforms):
        metrics = (
            "followers",
            "followers_change",
            "engagement",
            "engagement_rate",
            "posts",
            "post_likes",
            "post_comments",
            "post_shares",
            "post_views",
            "video_views",
            "profile_views",
            "page_likes",
            "active_ads",
            "new_ads",
            "stopped_ads",
            "avg_days_running",
        )
        result = {}
        for platform in platforms:
            for index, metric in enumerate(metrics):
                result[f"{platform}_{metric}"] = {"delta": round((index + 1) * 1.3, 1)}
        return result

    return {
        "history_state": "comparison",
        "capture_count": 3,
        "competitors": [
            {
                "competitor_id": "c-spa-ceylon",
                "name": "Spa Ceylon",
                "history_state": "comparison",
                "followers": {
                    "instagram": follower_block(41200, 40234, 680000),
                    "facebook": follower_block(155000, 154000, 682498),
                    "tiktok": follower_block(88000, 86000),
                    "youtube": follower_block(12400, None, 11800),
                },
                "ads": ad_block(
                    12, 10, 3, 1, 1, 18.4, 74,
                    ["facebook", "instagram", "tiktok"], 31,
                ),
                "metric_deltas": deltas(("instagram", "facebook", "tiktok", "youtube")),
            },
            {
                "competitor_id": "c-janet",
                "name": "Janet",
                "history_state": "comparison",
                "followers": {
                    "instagram": follower_block(647799, 646500, 647799),
                    "facebook": follower_block(90300, 89900),
                    "tiktok": follower_block(27000, None),
                    "youtube": follower_block(31000, 30500),
                },
                "ads": ad_block(
                    8, 6, 2, 2, 0, 9.75, 41,
                    ["facebook", "instagram", "tiktok"], 14,
                ),
                "metric_deltas": deltas(("instagram", "facebook", "tiktok", "youtube")),
            },
            {
                "competitor_id": "c-glow-skin",
                "name": "Glow Skin",
                "history_state": "comparison",
                "followers": {
                    "instagram": follower_block(15320, 15010),
                    "facebook": follower_block(4210, None),
                },
                "ads": {
                    "active": 0,
                    "kept": 0,
                    "new": [],
                    "rotated_out": [],
                    "stopped": [],
                    "avg_days_running_active": None,
                    "longest_running": None,
                    "platforms": [],
                    "variants": None,
                },
                "metric_deltas": deltas(("instagram", "facebook")),
            },
        ],
        "data_limits": {
            "meta_ads_metrics": "Meta returns no likes, comments, shares, spend, reach "
            "or impressions for Sri Lanka; only active/kept ad counts are available.",
            "tiktok_ads": "The TikTok ad library has no data for Sri Lanka, so TikTok "
            "ad spend and reach are unknown.",
            "google_ads": "Google ads come from the Ads Transparency Center and have "
            "no spend or impressions for Sri Lanka.",
        },
    }


def _canned_verdict(payload: dict) -> dict:
    """A valid answer for the synthetic payload: no digits, so no number can be invented."""
    ids = [str(row.get("competitor_id")) for row in payload.get("competitors") or []]
    return {
        "overall_summary": (
            "All competitors kept ads live; the captured data is incomplete on some platforms."
        ),
        "per_competitor": [
            {
                "competitor_id": competitor_id,
                "verdict": "Kept the same ads with no clear audience change.",
                "strengths": ["steady presence"],
                "risks": ["limited platform data"],
            }
            for competitor_id in ids
        ],
        "recommended_actions": [
            "Run the next capture to compare",
            "Review the longest-running ad",
        ],
    }


def _canned_verdict_json(payload: dict) -> str:
    return json.dumps(_canned_verdict(payload))


class _DryRunModels:
    def __init__(self, verdict_json: str):
        self.verdict_json = verdict_json
        self.calls = 0

    async def generate_content(self, *, model, contents, config):
        self.calls += 1
        return SimpleNamespace(
            text=self.verdict_json,
            usage_metadata=SimpleNamespace(
                prompt_token_count=1200,
                candidates_token_count=300,
                thoughts_token_count=200,
            ),
            candidates=[SimpleNamespace(finish_reason=ads_client.types.FinishReason.STOP)],
        )

    async def get(self, *, model, config=None):
        return SimpleNamespace(name=f"models/{model}")


class _DryRunAio:
    def __init__(self, verdict_json: str):
        self.models = _DryRunModels(verdict_json)

    async def aclose(self):
        return None


def _install_dry_run_sdk(verdict_json: str):
    """Replace genai.Client with an offline fake; return the original for restore."""
    original = ads_client.genai.Client

    def factory(*, api_key=None, http_options=None):
        return SimpleNamespace(api_key=api_key, http_options=http_options, aio=_DryRunAio(verdict_json))

    ads_client.genai.Client = factory
    return original


class _SchemaFallbackHandler(logging.Handler):
    """Collect the client's log records without printing them."""

    def __init__(self):
        super().__init__(level=logging.WARNING)
        self.messages: list[str] = []

    def emit(self, record):
        try:
            self.messages.append(record.getMessage())
        except Exception:
            self.messages.append("")


@dataclass
class RunResult:
    level: str
    checks: list[tuple[str, bool]] = field(default_factory=list)
    latency_sec: float = 0.0
    finish_reason: str | None = None
    input_tokens: int = 0
    output_tokens: int = 0
    reasoning_tokens: int = 0
    cost_usd: float | None = None
    fallback_fired: bool = False
    verdict: dict | None = None
    error_class: str | None = None
    error_message: str | None = None

    @property
    def ok(self) -> bool:
        return self.error_class is None and all(passed for _, passed in self.checks)


def _status(exc: BaseException) -> int | None:
    for attr in ("code", "status_code", "http_status"):
        value = getattr(exc, attr, None)
        if isinstance(value, int):
            return value
    response = getattr(exc, "response", None)
    status = getattr(response, "status_code", None)
    return status if isinstance(status, int) else None


def classify_error(exc: BaseException, last_result=None) -> str:
    message = str(exc).lower()
    status = _status(exc)
    if (
        status in (401, 403)
        or "api key" in message
        or "api_key" in message
        or "unauthenticated" in message
        or "permission" in message
    ):
        return "KEY PROBLEM"
    if status == 404 or ("model" in message and "not found" in message):
        return "MODEL NOT AVAILABLE FOR THIS KEY"
    if "thinking" in message:
        return "THINKING LEVEL NOT SUPPORTED BY THIS MODEL"
    if "response_schema" in message or "response schema" in message or (
        "schema" in message
        and any(marker in message for marker in ("invalid", "unsupported", "not supported", "400"))
    ):
        return "SCHEMA REJECTED AND FALLBACK ALSO FAILED"
    if (
        status == 429
        or "429" in message
        or "quota" in message
        or "rate limit" in message
        or "resourceexhausted" in message
    ):
        return "RATE LIMIT OR QUOTA"
    if (
        isinstance(exc, (asyncio.TimeoutError, TimeoutError))
        or "timeout" in message
        or "timed out" in message
        or "timeout" in type(exc).__name__.lower()
    ):
        return "TIMEOUT (client timeout is 120s)"
    finish = str(getattr(last_result, "finish_reason", "") or "").lower()
    if finish == "length" or "empty message content" in message or "finish_reason='length'" in message:
        return (
            "TRUNCATED: thinking likely consumed max_output_tokens "
            "(report reasoning_tokens vs max_tokens)"
        )
    if isinstance(exc, ValidationError):
        return "SCHEMA VALIDATION FAILED (response did not match AdsVerdict)"
    if isinstance(exc, ads_client.GeminiAdsJSONError):
        return "UNPARSEABLE JSON RESPONSE"
    return "UNKNOWN ERROR"


def _safe_error(exc: BaseException, key: str | None) -> str:
    text = f"{type(exc).__name__}: {exc}"
    if key:
        text = text.replace(key, "[REDACTED]")
    return text


def _word_count(text: str) -> int:
    return len(str(text or "").split())


def _limits_problems(verdict: AdsVerdict, payload: dict) -> list[str]:
    """ads_verdict's validate_verdict plus the prompt's word/item limits."""
    problems: list[str] = []
    try:
        validate_verdict(verdict, payload)
    except VerdictRejected as exc:
        problems.append(str(exc))
    for row in verdict.per_competitor:
        if _word_count(row.verdict) > MAX_VERDICT_WORDS:
            problems.append(f"{row.competitor_id}: verdict has more than {MAX_VERDICT_WORDS} words")
        if len(row.strengths) > MAX_ITEMS:
            problems.append(f"{row.competitor_id}: more than {MAX_ITEMS} strengths")
        if len(row.risks) > MAX_ITEMS:
            problems.append(f"{row.competitor_id}: more than {MAX_ITEMS} risks")
        for item in [*row.strengths, *row.risks]:
            if _word_count(item) > MAX_ITEM_WORDS:
                problems.append(
                    f"{row.competitor_id}: item has more than {MAX_ITEM_WORDS} words"
                )
    if len(verdict.recommended_actions) > MAX_ACTIONS:
        problems.append(f"more than {MAX_ACTIONS} recommended_actions")
    return problems


def _resolve_key_source() -> str:
    """Resolve through the client's order; return only the variable NAME."""
    ads_key = ads_client.resolve_provider_value(ads_client.KEY_ENV).strip()
    if ads_key:
        return ads_client.KEY_ENV
    video_key = ads_client.resolve_provider_value(ads_client.KEY_ALIASES[0]).strip()
    if video_key:
        return f"{ads_client.KEY_ALIASES[0]} (fallback)"
    raise ads_client.GeminiAdsKeyError(
        f"{ads_client.KEY_ENV} is not set and its {ads_client.KEY_ALIASES[0]} "
        "fallback is not set either."
    )


def _make_router(persist: bool) -> CostRouter:
    return CostRouter(persist=persist)


def _build_client(
    *,
    model: str | None,
    thinking_level: str,
    router: CostRouter,
    dry_run: bool,
):
    if dry_run:
        return ads_client.GeminiAdsClient(
            api_key="dry-run",
            model=model or ads_client.DEFAULT_MODEL,
            thinking_level=thinking_level,
            cost_router=router,
        )
    return ads_client.GeminiAdsClient(
        model=model,
        thinking_level=thinking_level,
        cost_router=router,
    )


def _print_header(
    model: str,
    level: str,
    max_tokens: int,
    prompt_chars: int,
    facts_chars: int,
    *,
    dry_run: bool = False,
):
    title = (
        "=== Ads Gemini smoke test (dry run, fake client) ==="
        if dry_run
        else "=== Ads Gemini live smoke test ==="
    )
    print(title)
    print("estimated cost: well under 1 US cent per call at the gemini-3.7-flash rate.")
    print(
        "note: the key lookup may read the settings table (read-only); if the "
        "database is unreachable it falls back to the environment."
    )
    print(f"model: {model}")
    print(f"thinking: {level}")
    print(f"max_tokens: {max_tokens}")
    print(f"schema: {AdsVerdict.__name__}")
    print(f"prompt characters: {prompt_chars}")
    print(f"compacted facts characters: {facts_chars}")


def run_once(
    *,
    client,
    payload: dict,
    prompt: str,
    level: str,
    model: str,
    router: CostRouter,
    key: str | None,
) -> RunResult:
    """One logical ask_json call, mirroring generate_verdict's arguments."""
    handler = _SchemaFallbackHandler()
    logger = ads_client.logger
    old_level = logger.level
    logger.setLevel(logging.WARNING)
    logger.addHandler(handler)
    answer = None
    error = None
    started = time.perf_counter()
    try:
        answer = asyncio.run(client.ask_json(prompt, AdsVerdict, stage=STAGE))
    except Exception as exc:  # noqa: BLE001 - reported, never re-raised
        error = exc
    finally:
        latency = time.perf_counter() - started
        logger.removeHandler(handler)
        logger.setLevel(old_level)

    last = client.last_result
    finish = getattr(last, "finish_reason", None)
    fallback_fired = any(
        "rejected the response_schema" in message.lower() for message in handler.messages
    )
    limits_problems: list[str] = []
    if answer is not None:
        limits_problems = _limits_problems(answer, payload)
    reasoning_ok = bool(last) and last.reasoning_tokens < 0.8 * max(client.max_tokens, 1)
    cost = None
    if last is not None and has_price(model):
        cost = router.calculate_cost(
            "gemini",
            model,
            input_tokens=last.input_tokens,
            output_tokens=last.output_tokens + last.reasoning_tokens,
        )

    result = RunResult(
        level=level,
        latency_sec=latency,
        finish_reason=finish,
        input_tokens=int(getattr(last, "input_tokens", 0) or 0),
        output_tokens=int(getattr(last, "output_tokens", 0) or 0),
        reasoning_tokens=int(getattr(last, "reasoning_tokens", 0) or 0),
        cost_usd=cost,
        fallback_fired=fallback_fired,
        verdict=answer.model_dump() if answer is not None else None,
    )
    if error is not None:
        result.error_class = classify_error(error, last)
        result.error_message = _safe_error(error, key)
    result.checks = [
        ("key resolved", True),
        ("model id exists / call succeeded", error is None),
        ("native schema accepted (no fallback)", error is None and not fallback_fired),
        ('finish_reason == "stop"', finish == "stop"),
        ("response validated against the real schema", answer is not None),
        ("verdict passes word/item limits", answer is not None and not limits_problems),
        ("reasoning_tokens < 80% of max_tokens", reasoning_ok),
    ]
    if limits_problems:
        print("limit problems: " + "; ".join(limits_problems))
    return result


def _print_single_result(result: RunResult, key_source: str):
    print(f"latency: {result.latency_sec:.3f} s")
    print(f"finish_reason: {result.finish_reason}")
    print(
        "tokens: "
        f"input={result.input_tokens} output={result.output_tokens} "
        f"reasoning={result.reasoning_tokens}"
    )
    if result.cost_usd is None:
        print("estimated cost: unpriced model (no PROVIDER_RATES entry)")
    else:
        print(f"estimated cost: ${result.cost_usd:.6f} (estimate only)")
    if result.fallback_fired:
        print("native schema: REJECTED, fallback used")
    elif result.error_class and result.finish_reason is None:
        print("native schema: N/A (no response)")
    else:
        print("native schema: ACCEPTED")
    if result.error_class:
        print(f"error: {result.error_message}")
        print(f"classification: {result.error_class}")
    if result.verdict is not None:
        print("parsed verdict:")
        print(json.dumps(result.verdict, indent=2, ensure_ascii=False))
    print("CHECKLIST")
    for name, passed in result.checks:
        label = "PASS" if passed else "FAIL"
        suffix = f" ({key_source})" if name == "key resolved" else ""
        print(f"[{label}] {name}{suffix}")
    print(f"RESULT: {'PASS' if result.ok else 'FAIL'}")


def _matrix_table(rows: list[RunResult]) -> None:
    print("")
    print(f"{'level':<7}{'result':<8}{'finish':<10}{'input':>8}{'output':>8}"
          f"{'think':>8}{'latency_s':>11}{'cost_usd':>12}  note")
    for row in rows:
        cost = "-" if row.cost_usd is None else f"${row.cost_usd:.6f}"
        note = row.error_class or ("fallback" if row.fallback_fired else "native")
        print(
            f"{row.level:<7}{'PASS' if row.ok else 'FAIL':<8}"
            f"{str(row.finish_reason or '-'):<10}{row.input_tokens:>8}"
            f"{row.output_tokens:>8}{row.reasoning_tokens:>8}"
            f"{row.latency_sec:>11.3f}{cost:>12}  {note}"
        )
    print(f"RESULT: {'PASS' if all(row.ok for row in rows) else 'FAIL'}")


async def _get_model(client):
    sdk = ads_client.genai.Client(
        api_key=client.api_key,
        http_options=ads_client.types.HttpOptions(
            timeout=int(ads_client.DEFAULT_TIMEOUT_SEC * 1000)
        ),
    )
    try:
        return await sdk.aio.models.get(model=client.model)
    finally:
        try:
            await sdk.aio.aclose()
        except Exception:
            pass


def _check_model(*, args, router: CostRouter, dry_run: bool) -> int:
    print("=== Ads Gemini model check (no generation call) ===")
    model = args.model or (ads_client.DEFAULT_MODEL if dry_run else None)
    client = _build_client(
        model=model,
        thinking_level=ads_client.DEFAULT_THINKING_LEVEL,
        router=router,
        dry_run=dry_run,
    )
    print(f"model: {client.model}")
    try:
        found = asyncio.run(_get_model(client))
    except Exception as exc:  # noqa: BLE001 - reported, never re-raised
        print(f"error: {_safe_error(exc, client.api_key)}")
        print(f"classification: {classify_error(exc)}")
        print("RESULT: FAIL")
        return 1
    name = getattr(found, "name", None) or client.model
    print(f"model exists: {name}")
    print("RESULT: PASS")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check-model", action="store_true", help="only verify the model id (no generation call)")
    parser.add_argument("--thinking", metavar="LEVEL", help="LOW | MEDIUM | HIGH (MINIMAL is rejected)")
    parser.add_argument("--model", metavar="NAME", help="override the model for this run")
    parser.add_argument("--matrix", action="store_true", help="run LOW, MEDIUM and HIGH sequentially")
    parser.add_argument("--persist", action="store_true", help="write the usage_events row (database write)")
    parser.add_argument("--dry-run", action="store_true", help="offline fake client, no key or network")
    parser.add_argument("--yes", action="store_true", help="allow a live run when stdout is not a TTY")
    args = parser.parse_args(argv)

    if args.check_model and args.matrix:
        print("error: --check-model and --matrix cannot be combined", file=sys.stderr)
        return 2
    if args.matrix and args.thinking:
        print("error: --matrix runs all three levels; do not combine it with --thinking", file=sys.stderr)
        return 2
    if args.check_model and args.persist:
        print("error: --persist has no effect with --check-model", file=sys.stderr)
        return 2
    if not args.dry_run and not args.yes and not sys.stdout.isatty():
        print(
            "Refusing to run live: stdout is not a TTY. Re-run interactively or pass --yes.",
            file=sys.stderr,
        )
        return 2

    try:
        if args.thinking:
            level = ads_client.resolve_thinking_level(args.thinking)
        elif args.matrix or args.dry_run:
            level = ads_client.DEFAULT_THINKING_LEVEL
        else:
            level = ads_client.resolve_thinking_level(None)
    except ValueError as exc:
        print(f"error: {exc}")
        return 2

    router = _make_router(args.persist)
    if args.persist:
        print(
            "WARNING: --persist is on: this run writes a usage_events row to whichever "
            "database the environment points at."
        )

    key = None
    key_source = "dry-run fake (no key needed)"
    if args.dry_run:
        payload = compact_facts(synthetic_facts())
        facts_json = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        original = _install_dry_run_sdk(_canned_verdict_json(payload))
        try:
            if args.check_model:
                return _check_model(args=args, router=router, dry_run=True)
            prompt = build_prompt(payload)
            clients = []
            levels = list(ads_client.THINKING_LEVELS) if args.matrix else [level]
            for current_level in levels:
                client = _build_client(
                    model=args.model,
                    thinking_level=current_level,
                    router=router,
                    dry_run=True,
                )
                if client.max_tokens < VERDICT_MIN_MAX_TOKENS:
                    client.max_tokens = VERDICT_MIN_MAX_TOKENS
                clients.append((current_level, client, prompt))
            _print_header(
                clients[0][1].model,
                "/".join(levels),
                clients[0][1].max_tokens,
                len(prompt),
                len(facts_json),
                dry_run=True,
            )
            print(f"key source: {key_source}")
            if args.matrix:
                rows = [
                    run_once(
                        client=client,
                        payload=payload,
                        prompt=prompt,
                        level=current_level,
                        model=client.model,
                        router=router,
                        key=None,
                    )
                    for current_level, client, prompt in clients
                ]
                _matrix_table(rows)
                return 0 if all(row.ok for row in rows) else 1
            result = run_once(
                client=clients[0][1],
                payload=payload,
                prompt=prompt,
                level=level,
                model=clients[0][1].model,
                router=router,
                key=None,
            )
            _print_single_result(result, key_source)
            return 0 if result.ok else 1
        finally:
            ads_client.genai.Client = original

    try:
        key_source = _resolve_key_source()
    except ads_client.GeminiAdsKeyError as exc:
        print(f"KEY PROBLEM: {exc}")
        print("RESULT: FAIL")
        return 1

    try:
        probe = _build_client(
            model=args.model,
            thinking_level=level,
            router=router,
            dry_run=False,
        )
        key = probe.api_key
    except ads_client.GeminiAdsKeyError as exc:
        print(f"KEY PROBLEM: {exc}")
        print("RESULT: FAIL")
        return 1

    print(f"key source: {key_source}")
    if args.check_model:
        return _check_model(args=args, router=router, dry_run=False)

    payload = compact_facts(synthetic_facts())
    facts_json = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    prompt = build_prompt(payload)
    levels = list(ads_client.THINKING_LEVELS) if args.matrix else [level]
    clients = []
    for current_level in levels:
        client = _build_client(
            model=args.model,
            thinking_level=current_level,
            router=router,
            dry_run=False,
        )
        if client.max_tokens < VERDICT_MIN_MAX_TOKENS:
            client.max_tokens = VERDICT_MIN_MAX_TOKENS
        clients.append((current_level, client))
    key = clients[0][1].api_key

    _print_header(clients[0][1].model, "/".join(levels), clients[0][1].max_tokens, len(prompt), len(facts_json))
    if args.matrix:
        rows = [
            run_once(
                client=client,
                payload=payload,
                prompt=prompt,
                level=current_level,
                model=client.model,
                router=router,
                key=key,
            )
            for current_level, client in clients
        ]
        _matrix_table(rows)
        return 0 if all(row.ok for row in rows) else 1
    result = run_once(
        client=clients[0][1],
        payload=payload,
        prompt=prompt,
        level=level,
        model=clients[0][1].model,
        router=router,
        key=key,
    )
    _print_single_result(result, key_source)
    return 0 if result.ok else 1


if __name__ == "__main__":
    raise SystemExit(main())

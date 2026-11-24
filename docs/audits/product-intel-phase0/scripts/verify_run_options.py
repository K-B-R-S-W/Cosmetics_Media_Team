"""Step C0 — prove the run-option contract WITHOUT spending anything.

The pilot runner sets a charge cap, an item cap, a run timeout and a memory cap on
every run. If a parameter is not actually supported, Apify ignores it and the cap
silently does not apply - the worst possible failure for a cost-controlled pilot.

The Python client takes snake_case arguments and maps them to the API's camelCase query
parameters itself, so this script checks BOTH sides: the public keyword arguments in
``inspect.signature`` and the camelCase keys the client actually sends.

No network call is made and no run is started.

Run:
    python scripts/verify_run_options.py
"""

from __future__ import annotations

import inspect
import re
import sys

# snake_case argument -> the API query parameter it must produce. The client maps
# memory and timeout to the bare `memory`/`timeout` query names (verified in the
# installed source), which is exactly the kind of detail that silently breaks a cap.
REQUIRED = {
    "max_total_charge_usd": "maxTotalChargeUsd",
    "max_items": "maxItems",
    "run_timeout": "timeout",
    "memory_mbytes": "memory",
}


def main() -> int:
    try:
        from apify_client import ApifyClient
        import apify_client
    except ImportError:
        print("apify-client is not installed")
        return 1

    client = ApifyClient("not-a-real-token")
    actor_client = client.actor("someone~an-actor")

    failures = 0
    # ``call()`` delegates to ``start()``; only ``start()`` builds the query string, so
    # the API-parameter check belongs there. ``call()`` is still checked for forwarding.
    for method_name in ("start", "call"):
        method = getattr(actor_client, method_name, None)
        if method is None:
            print(f"  {method_name}: absent")
            failures += 1
            continue
        signature = inspect.signature(method)
        source = inspect.getsource(method)
        builds_params = "_build_params" in source
        print(f"{method_name}():")
        for argument, query_name in REQUIRED.items():
            has_argument = argument in signature.parameters
            if builds_params:
                sends = bool(re.search(rf"\b{query_name}\s*=", source))
            else:
                # Delegation: it must pass the argument through under its Python name.
                sends = bool(re.search(rf"\b{argument}\s*=", source))
            print(
                f"  {'OK  ' if has_argument else 'MISS'} argument {argument:22} "
                f"-> {'OK  ' if sends else 'MISS'} "
                f"{'api param ' + query_name if builds_params else 'forwarded'}"
            )
            if not (has_argument and sends):
                failures += 1

        # The timeout is a timedelta in 3.x; print the annotation so the report is exact.
        annotation = signature.parameters.get("run_timeout")
        if annotation is not None:
            print(f"  run_timeout annotation: {annotation.annotation}")
        print()

    version = getattr(apify_client, "__version__", "unknown")
    print(f"apify-client version: {version}")
    if failures:
        print(f"FAILED: {failures} required run option(s) are not supported")
        return 1
    print("All four Phase 0 caps are supported as run options (no run was started).")
    return 0


if __name__ == "__main__":
    sys.exit(main())

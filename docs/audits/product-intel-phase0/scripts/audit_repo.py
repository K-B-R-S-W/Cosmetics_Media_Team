"""Step A — collect the read-only repo findings with exact file:line references.

Everything here is static inspection of the checked-out tree: no network, no database,
no writes outside the output JSON. It exists so the report's Step A section cites
line numbers that were measured rather than remembered.

Run:
    python scripts/audit_repo.py [--out data/repo_findings.json]
"""

from __future__ import annotations

import argparse
import ast
import json
import re
from datetime import datetime, timezone
from pathlib import Path

AUDIT_ROOT = Path(__file__).resolve().parent.parent
REPO_ROOT = AUDIT_ROOT.parents[2]
BACKEND = REPO_ROOT / "cosmetics-video-qc" / "backend"
FRONTEND = REPO_ROOT / "cosmetics-video-qc" / "frontend"


def find_lines(path: Path, pattern: str, *, limit: int = 40) -> list[dict]:
    """Line numbers where a regex matches, with the stripped text."""
    if not path.exists():
        return [{"error": f"missing: {path}"}]
    hits = []
    compiled = re.compile(pattern)
    for number, line in enumerate(path.read_text(encoding="utf-8", errors="ignore").splitlines(), 1):
        if compiled.search(line):
            hits.append({"line": number, "text": line.strip()[:180]})
            if len(hits) >= limit:
                break
    return hits


def relative(path: Path) -> str:
    """Repo-relative POSIX path so the report can cite it directly."""
    try:
        return path.relative_to(REPO_ROOT).as_posix()
    except ValueError:
        return str(path)


def apify_client_findings() -> dict:
    path = BACKEND / "competitors" / "apify_client.py"
    source = path.read_text(encoding="utf-8")
    tree = ast.parse(source)

    functions = {}
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            functions[node.name] = {
                "line": node.lineno,
                "end_line": getattr(node, "end_lineno", node.lineno),
            }

    # Does _call_actor_with_failover pass ANY spend/time/memory cap to the actor call?
    caps = {}
    for name in ("max_items", "max_total_charge_usd", "memory_mbytes", "run_timeout"):
        caps[name] = {
            "used_in_file": name in source,
            "occurrences": [
                {"line": hit["line"], "text": hit["text"]}
                for hit in find_lines(path, rf"\b{name}\b", limit=5)
            ],
        }

    return {
        "file": relative(path),
        "line_count": len(source.splitlines()),
        "key_functions": {name: functions[name] for name in (
            "_get_tokens", "_call_actor_with_failover", "_charged_event_cost",
            "is_apify_quota_error", "_run_with_deadline", "fetch_competitor_posts",
        ) if name in functions},
        "workload_token_names": find_lines(path, r"APIFY_API_TOKEN_", limit=30),
        "env_timeout_constants": find_lines(path, r"APIFY_(HTTP_TIMEOUT_SEC|MAX_RETRIES|WAIT_TIMEOUT_SEC|RUN_DEADLINE_SEC)\s*="),
        "spend_caps_passed_to_actor": caps,
        "workload_enum": find_lines(path, r'"\w+":\s+"[\w/.-]+",', limit=20),
    }


def resolver_findings() -> dict:
    """Can a NEW workload resolve tokens without a code change?"""
    path = BACKEND / "competitors" / "apify_client.py"
    source = path.read_text(encoding="utf-8")
    # The resolver builds f-strings from the workload name, so a new workload needs no
    # edit to the FUNCTION; it needs the env names to exist and the tests to know them.
    dynamic = 'slot1_name = f"APIFY_API_TOKEN_{w_key}_1"' in source
    return {
        "resolver_is_dynamic": dynamic,
        "evidence": find_lines(path, r"slot[12]_name = f\"APIFY_API_TOKEN_", limit=5),
        "hard_coded_workload_branches": find_lines(
            path, r'if workload (==|in) ', limit=10
        ),
        "fallback_chain": find_lines(path, r"names\.extend\(", limit=10),
    }


def registry_findings() -> dict:
    """The competitors table shape and how domains are normalised."""
    schema_candidates = [BACKEND / "db" / "supabase_schema.sql"]
    shape = {}
    for candidate in schema_candidates:
        if not candidate.exists():
            continue
        hits = find_lines(candidate, r"CREATE TABLE.*competitors|website_domain|alternate_domains|is_own|is_active", limit=30)
        shape[relative(candidate)] = hits

    domains_py = BACKEND / "competitors" / "domains.py"
    return {
        "schema_hits": shape,
        "domain_normalisation": {
            "file": relative(domains_py),
            "max_alternate_domains": find_lines(domains_py, r"MAX_ALTERNATE_DOMAINS\s*="),
            "rejected_hosts": find_lines(domains_py, r"^\s*\"[\w.-]+\",\s*$", limit=25),
            "normalize_domain": find_lines(domains_py, r"def normalize_domain"),
            "competitor_domains": find_lines(domains_py, r"def competitor_domains"),
        },
        "migration_019": {
            "file": relative(BACKEND / "db" / "migration_019_competitor_website_domain.sql"),
            "lines": find_lines(
                BACKEND / "db" / "migration_019_competitor_website_domain.sql",
                r"ALTER TABLE|ADD COLUMN",
            ),
        },
    }


def scan_identity_findings() -> dict:
    run_scope = BACKEND / "competitors" / "run_scope.py"
    migration = BACKEND / "db" / "migration_028_scraper_run_scope_key.sql"
    return {
        "run_scope": {
            "file": relative(run_scope),
            "key_shape": find_lines(run_scope, r"parts = \[|return \":\"\.join"),
            "canonical_target": find_lines(run_scope, r"def canonical_target"),
            "run_type_aliases": find_lines(run_scope, r"RUN_TYPE_ALIASES"),
        },
        "migration_028": {
            "file": relative(migration),
            "partial_unique_index": find_lines(migration, r"CREATE UNIQUE INDEX|WHERE status IN"),
        },
        "schedule_tick": {
            "file": relative(BACKEND / "competitors" / "schedule_tick.py"),
            "settings_key": find_lines(BACKEND / "competitors" / "schedule_tick.py", r"SETTINGS_KEY\s*="),
            "run_types": find_lines(BACKEND / "competitors" / "schedule_tick.py", r"_RUN_TYPE\s*="),
            "scope_key_call": find_lines(BACKEND / "competitors" / "schedule_tick.py", r"scope_key\("),
        },
        "worker_idle_exit": {
            "file": relative(BACKEND / "worker" / "idle_exit.py"),
            "observe": find_lines(BACKEND / "worker" / "idle_exit.py", r"def observe|idle_exit_sec"),
        },
        "frontend_wake": {
            "file": relative(FRONTEND / "src" / "lib" / "wakeWorker.js"),
            "fly_start": find_lines(FRONTEND / "src" / "lib" / "wakeWorker.js", r"machines/.*start|FLY_WORKER_MACHINE_ID"),
        },
    }


def cost_tracking_findings() -> list[dict]:
    """Every existing spend cap, so Phase 1 reuses rather than reinvents."""
    hits = []
    patterns = (
        (r"COMPETITOR_PROFILE_COST_CAP_USD", "profile capture cap"),
        (r"POST_REFRESH_MAX_USD", "post refresh cap"),
        (r"TIKTOK_ADS_SWEEP_BUDGET_USD", "tiktok ads sweep cap"),
        (r"GOOGLE_ADS_BUDGET_USD", "google ads sweep cap"),
        (r"DAILY_BUDGET_USD", "daily analysis budget"),
        (r"OCR_MAX_COST_USD", "ocr per-run cap"),
        (r"AI_FINDERS_MAX_COST_USD", "ai finders cap"),
    )
    for pattern, label in patterns:
        for path in BACKEND.rglob("*.py"):
            if "__pycache__" in path.parts or "tests" in path.parts:
                continue
            found = find_lines(path, pattern, limit=3)
            for hit in found:
                if "error" in hit:
                    continue
                hits.append({
                    "cap": label,
                    "file": relative(path),
                    "line": hit["line"],
                    "text": hit["text"],
                })
    return hits


def frontend_findings() -> dict:
    nav = FRONTEND / "src" / "app" / "components" / "NavLinks.jsx"
    package = FRONTEND / "package.json"
    return {
        "nav_links": {
            "file": relative(nav),
            "link_array": find_lines(nav, r"href: \"/"),
        },
        "routes": sorted(
            p.name for p in (FRONTEND / "src" / "app").iterdir() if p.is_dir()
        ),
        "playwright": {
            "package_json_scripts": json.loads(package.read_text(encoding="utf-8"))["scripts"],
            "e2e_dir": relative(FRONTEND / "e2e"),
            "e2e_spec_count": len(list((FRONTEND / "e2e").glob("*.spec.mjs"))),
        },
    }


def migration_findings() -> dict:
    db = BACKEND / "db"
    numbers = []
    for path in db.glob("migration_*.sql"):
        if path.name.endswith("_down.sql"):
            continue
        match = re.match(r"migration_(\d+)_", path.name)
        if match:
            numbers.append(int(match.group(1)))
    reviewed = BACKEND / "db" / "reviewed_migrations.py"
    migrate = BACKEND / "db" / "migrate.py"
    return {
        "highest_migration_number": max(numbers) if numbers else None,
        "migration_count": len(numbers),
        "missing_numbers": sorted(set(range(1, max(numbers) + 1)) - set(numbers)) if numbers else [],
        "next_number_for_phase1": (max(numbers) + 1) if numbers else 1,
        "reviewed_allowlist": {
            "file": relative(reviewed),
            "entry_count": len(re.findall(r"ReviewedMigration\(", reviewed.read_text(encoding="utf-8"))),
        },
        "runner_guards": {
            "file": relative(migrate),
            "destructive_patterns": find_lines(migrate, r"^\s*\(re\.compile", limit=10),
            "non_idempotent": find_lines(migrate, r"non_idempotent_reasons|CREATE TABLE without|ADD COLUMN without"),
        },
    }


def env_example_findings() -> dict:
    backend_example = BACKEND / ".env.example"
    frontend_example = FRONTEND / ".env.example"
    tests = BACKEND / "tests" / "test_env_example_complete.py"
    blank = BACKEND / "tests" / "test_blank_numeric_env.py"

    def names(path: Path) -> set[str]:
        found = set()
        for line in path.read_text(encoding="utf-8").splitlines():
            stripped = line.strip()
            if stripped and not stripped.startswith("#") and "=" in stripped:
                found.add(stripped.split("=", 1)[0].strip())
        return found

    backend_names = names(backend_example)
    tests_source = tests.read_text(encoding="utf-8")
    return {
        "backend_env_example": {
            "file": relative(backend_example),
            "variable_count": len(backend_names),
            "has_product_intel_token": any("PRODUCT_INTEL" in name for name in backend_names),
            "apify_token_names": sorted(name for name in backend_names if "APIFY" in name),
        },
        "frontend_env_example": {
            "file": relative(frontend_example),
            "variable_count": len(names(frontend_example)),
            "has_product_intel_token": any("PRODUCT_INTEL" in name for name in names(frontend_example)),
        },
        "tests_that_will_need_the_new_names": {
            "test_env_example_complete": {
                "file": relative(tests),
                "dynamic_name_tuples": find_lines(tests, r"for workload in \(", limit=6),
                "backend_dynamic_names_decl": find_lines(tests, r"BACKEND_DYNAMIC_NAMES"),
                "frontend_dynamic_names_decl": find_lines(tests, r"FRONTEND_DYNAMIC_NAMES"),
            },
            "test_blank_numeric_env": {
                "file": relative(blank),
                "import_time_reads": find_lines(blank, r"APIFY_|IMPORT_TIME_READS"),
            },
        },
        "test_source_mentions_product_intel": "PRODUCT_INTEL" in tests_source,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Step A repo audit (static, offline)")
    parser.add_argument("--out", default=str(AUDIT_ROOT / "data" / "repo_findings.json"))
    args = parser.parse_args(argv)

    findings = {
        "read_at": datetime.now(timezone.utc).isoformat(),
        "repo_root": str(REPO_ROOT),
        "audited_paths": {
            "backend": relative(BACKEND),
            "frontend": relative(FRONTEND),
        },
        "apify_client": apify_client_findings(),
        "token_resolver": resolver_findings(),
        "registry": registry_findings(),
        "scan_identity": scan_identity_findings(),
        "existing_cost_caps": cost_tracking_findings(),
        "frontend": frontend_findings(),
        "migrations": migration_findings(),
        "env_examples": env_example_findings(),
    }

    destination = Path(args.out)
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(findings, indent=2, ensure_ascii=False), encoding="utf-8")

    client = findings["apify_client"]
    caps = client["spend_caps_passed_to_actor"]
    print(f"apify_client.py lines            : {client['line_count']}")
    print(f"resolver is dynamic              : {findings['token_resolver']['resolver_is_dynamic']}")
    print("spend caps used in apify_client  :")
    for name, info in caps.items():
        print(f"  {name:24} used={info['used_in_file']}")
    print(f"existing cost caps found         : {len(findings['existing_cost_caps'])}")
    print(f"highest migration                : {findings['migrations']['highest_migration_number']}")
    print(f"next number for Phase 1          : {findings['migrations']['next_number_for_phase1']}")
    print(f"backend .env.example variables   : {findings['env_examples']['backend_env_example']['variable_count']}")
    print(f"  mentions PRODUCT_INTEL         : {findings['env_examples']['backend_env_example']['has_product_intel_token']}")
    print(f"routes                           : {', '.join(findings['frontend']['routes'])}")
    print(f"\nwrote {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

"""Show which company and Supabase project an env file points at. Prints NO secrets.

  python scripts/use_company.py path/to/supplement-vault.env

Prints the company key and the Supabase project (first 4 characters of the reference
only), and warns when the file has no COMPANY_KEY or when backend/.env or
frontend/.env.local in this checkout point at a DIFFERENT company or project. Run it
before switching a machine from one company to the other. It never copies or changes files.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
LOCAL_FILES = [REPO / "backend" / ".env", REPO / "frontend" / ".env.local"]


def read_env(path: Path) -> dict[str, str]:
    values: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        values[key.strip()] = value.strip().strip('"').strip("'")
    return values


def project_ref(values: dict[str, str]) -> str | None:
    url = values.get("SUPABASE_URL") or values.get("NEXT_PUBLIC_SUPABASE_URL") or ""
    match = re.match(r"https://([a-z0-9]+)\.supabase\.co", url)
    return match.group(1) if match else None


def describe(values: dict[str, str]) -> tuple[str | None, str | None]:
    return (values.get("COMPANY_KEY") or None, project_ref(values))


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print(__doc__)
        return 2
    target = Path(argv[1])
    if not target.is_file():
        print(f"Not found: {target}")
        return 2
    company, ref = describe(read_env(target))
    print(f"{target.name}: company={company or '(COMPANY_KEY missing)'} supabase={(ref or '?')[:4]}...")
    problems = 0
    if not company:
        print("  WARNING: no COMPANY_KEY; the isolation guard would be off.")
        problems += 1
    for local in LOCAL_FILES:
        if not local.is_file():
            continue
        other_company, other_ref = describe(read_env(local))
        same = other_company == company and other_ref == ref
        print(f"  {local.relative_to(REPO)}: company={other_company or '-'} supabase={(other_ref or '?')[:4]}... {'same' if same else 'DIFFERENT'}")
        problems += 0 if same else 1
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))

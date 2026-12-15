import importlib.util
from pathlib import Path

SPEC = importlib.util.spec_from_file_location(
    "check_company_data", Path(__file__).resolve().parents[2] / "scripts" / "ci" / "check_company_data.py"
)
gate = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(gate)


def test_real_env_files_and_company_named_files_fail_but_examples_pass():
    for bad in [".env", "backend/.env.local", "supplement-vault.env", "x/companies/a.json", "data/SupplementVault_Competitor_Directory.xlsx", "a/b.xlsx"]:
        assert gate.check_path(bad), bad
    for good in ["backend/.env.example", "frontend/.env.example", "backend/main.py", "docs/notes.md"]:
        assert gate.check_path(good) == [], good


def test_a_real_supabase_project_url_fails_but_a_dummy_one_does_not():
    assert gate.check_text("docs/a.md", "see https://abcdefghijklmnopqrst.supabase.co now")
    assert gate.check_text("docs/a.md", "https://build-dummy.supabase.co") == []
    assert gate.check_text("docs/a.md", "https://<project-ref>.supabase.co") == []


def test_the_repository_itself_is_clean():
    root = Path(__file__).resolve().parents[3]
    assert gate.run(gate.tracked_files(root), root) == []

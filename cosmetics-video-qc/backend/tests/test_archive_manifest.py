import subprocess

import pytest

from scripts.build_support_archive import SECRET_PATTERNS, ensure_outside_worktree, read_archive_file, tracked_files, validate_manifest


def test_archive_manifest_rejects_secrets_and_generated_files():
    rejected = validate_manifest([
        "backend/.env", "frontend/.env.local", "backend/.pytest_cache/state",
        "frontend/node_modules/pkg/index.js", "frontend/.next/build", "backend/data/uploads/a.mp4",
        "backend/data/frames/a.jpg", "local.sqlite", ".venv/bin/python", "support.zip",
    ])
    assert len(rejected) == 10
    assert validate_manifest(["backend/worker/runner.py", "frontend/src/app/page.jsx"]) == []


def test_archive_output_rejects_any_location_inside_repository(tmp_path):
    worktree = tmp_path / "repository"
    app = worktree / "cosmetics-video-qc"
    app.mkdir(parents=True)
    with pytest.raises(ValueError, match="outside the Git worktree"):
        ensure_outside_worktree(worktree / "NOW" / "support.zip", worktree)
    ensure_outside_worktree(tmp_path / "outside" / "support.zip", worktree)


def test_archive_manifest_uses_tracked_files_only(monkeypatch, tmp_path):
    worktree = tmp_path / "repository"
    root = worktree / "cosmetics-video-qc"
    root.mkdir(parents=True)
    tracked = root / "tracked.py"
    tracked.write_text("pass\n", encoding="utf-8")
    monkeypatch.setattr("scripts.build_support_archive.git_worktree_root", lambda _path: worktree)

    def fake_run(command, **_kwargs):
        assert "--others" not in command
        return subprocess.CompletedProcess(command, 0, stdout="cosmetics-video-qc/tracked.py\n")

    monkeypatch.setattr("scripts.build_support_archive.subprocess.run", fake_run)
    assert tracked_files(root) == ["tracked.py"]


def test_archive_rejects_tracked_symlinks(tmp_path):
    root = tmp_path / "app"
    root.mkdir()
    outside = tmp_path / "secret.env"
    outside.write_text("DATABASE_PASSWORD=" + "recognizable-" + "secret", encoding="utf-8")
    link = root / "tracked.txt"
    try:
        link.symlink_to(outside)
    except OSError:
        pytest.skip("symlinks are unavailable on this platform")
    with pytest.raises(RuntimeError, match="tracked symlink"):
        read_archive_file(root, "tracked.txt")


@pytest.mark.parametrize("secret", [
    b"SUPABASE_SERVICE_ROLE_KEY=" + b"a" * 32,
    b"postgresql://admin:" + b"p" * 24 + b"@db.example.test/postgres",
    b"ghp_" + b"g" * 32,
    b"sb_secret_" + b"s" * 32,
])
def test_archive_secret_patterns_cover_deployed_credentials(secret):
    assert any(pattern.search(secret) for pattern in SECRET_PATTERNS)

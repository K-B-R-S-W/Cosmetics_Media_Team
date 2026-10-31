from __future__ import annotations

import argparse
import fnmatch
import os
import re
import subprocess
import zipfile
from pathlib import Path, PurePosixPath

EXCLUDED_PARTS = {"node_modules", ".next", ".venv", "venv", "__pycache__", ".pytest_cache", ".ruff_cache", "uploads", "frames"}
EXCLUDED_GLOBS = (".env", ".env.*", "*.db", "*.sqlite", "*.sqlite3", "*.pyc", "*.zip")
SECRET_PATTERNS = (
    re.compile(rb"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----"),
    re.compile(rb"AIza[0-9A-Za-z_-]{30,}"),
    re.compile(rb"gsk_[0-9A-Za-z]{20,}"),
    re.compile(rb"apify_api_[0-9A-Za-z]{20,}"),
    re.compile(rb"eyJ[0-9A-Za-z_-]{20,}\.[0-9A-Za-z_-]{20,}\.[0-9A-Za-z_-]{20,}"),
    re.compile(rb"sb_secret_[0-9A-Za-z_-]{20,}"),
    re.compile(rb"gh[pousr]_[0-9A-Za-z]{20,}"),
    re.compile(rb"sk-[0-9A-Za-z_-]{20,}"),
    re.compile(rb"xox[baprs]-[0-9A-Za-z-]{20,}"),
    re.compile(rb"AKIA[0-9A-Z]{16}"),
    re.compile(rb"postgres(?:ql)?://[^\s:@/]+:[^\s@/]+@", re.IGNORECASE),
    re.compile(rb"authorization\s*:\s*bearer\s+[0-9A-Za-z._~+/-]{16,}", re.IGNORECASE),
    re.compile(
        rb"(?:password|passwd|api[_-]?key|access[_-]?secret|service[_-]?role[_-]?key)"
        rb"[\"']?\s*[:=]\s*[\"']?(?!(?:example|placeholder|changeme|your[_-]|resolve[_-]|process\.|os\.|self\.|config\.|settings\.))[0-9A-Za-z._~+/-]{16,}",
        re.IGNORECASE,
    ),
)


def validate_manifest(paths: list[str]) -> list[str]:
    rejected = []
    for raw in paths:
        path = PurePosixPath(raw.replace("\\", "/"))
        if any(part in EXCLUDED_PARTS for part in path.parts):
            rejected.append(raw)
            continue
        if any(fnmatch.fnmatch(path.name, pattern) for pattern in EXCLUDED_GLOBS):
            rejected.append(raw)
    return rejected


def tracked_files(root: Path) -> list[str]:
    worktree = git_worktree_root(root)
    relative_root = root.relative_to(worktree)
    root_path = str(relative_root).replace("\\", "/")
    pathspec = "." if root == worktree else root_path
    output = subprocess.run(
        ["git", "ls-files", "--cached", "--", pathspec],
        cwd=worktree,
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    prefix = "" if root == worktree else f"{root_path.rstrip('/')}/"
    return [
        line[len(prefix):]
        for line in output.splitlines()
        if line.startswith(prefix)
        and ((root / line[len(prefix):]).exists() or (root / line[len(prefix):]).is_symlink())
    ]


def git_worktree_root(path: Path) -> Path:
    output = subprocess.run(
        ["git", "rev-parse", "--show-toplevel"],
        cwd=path,
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()
    return Path(output).resolve()


def ensure_outside_worktree(output: Path, worktree: Path) -> None:
    resolved_output = output.resolve()
    resolved_worktree = worktree.resolve()
    if resolved_output == resolved_worktree or resolved_worktree in resolved_output.parents:
        raise ValueError("archive output must be outside the Git worktree")


def read_archive_file(root: Path, relative: str) -> bytes:
    candidate = root / relative
    current = root
    for part in PurePosixPath(relative.replace("\\", "/")).parts:
        current = current / part
        if current.is_symlink():
            raise RuntimeError(f"tracked symlink is not allowed in support archives: {relative}")
    resolved_root = root.resolve()
    resolved_candidate = candidate.resolve()
    if resolved_candidate == resolved_root or resolved_root not in resolved_candidate.parents:
        raise RuntimeError(f"archive input escapes the application worktree: {relative}")
    if not candidate.is_file():
        raise RuntimeError(f"archive input is not a regular file: {relative}")
    flags = os.O_RDONLY | getattr(os, "O_BINARY", 0)
    if hasattr(os, "O_NOFOLLOW"):
        flags |= os.O_NOFOLLOW
    descriptor = os.open(candidate, flags)
    try:
        with os.fdopen(descriptor, "rb", closefd=False) as handle:
            return handle.read()
    finally:
        os.close(descriptor)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    files = tracked_files(root)
    rejected = validate_manifest(files)
    included = [path for path in files if path not in rejected]
    contents = {}
    for relative in included:
        content = read_archive_file(root, relative)
        if any(pattern.search(content) for pattern in SECRET_PATTERNS):
            raise RuntimeError(f"secret pattern detected in tracked file: {relative}")
        contents[relative] = content
    print(f"included={len(included)} excluded={len(rejected)}")
    if args.dry_run:
        return 0
    if not args.output:
        parser.error("--output is required unless --dry-run is used")
    output = args.output.resolve()
    try:
        ensure_outside_worktree(output, git_worktree_root(root))
    except ValueError as exc:
        parser.error(str(exc))
    if output.exists():
        parser.error("refusing to overwrite an existing archive")
    with zipfile.ZipFile(output, "x", compression=zipfile.ZIP_DEFLATED) as archive:
        for relative in included:
            archive.writestr(f"cosmetics-video-qc/{relative}", contents[relative])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

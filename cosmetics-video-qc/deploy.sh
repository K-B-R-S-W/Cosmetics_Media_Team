#!/usr/bin/env bash
set -euo pipefail

sha="${1:-}"
if [[ ! "$sha" =~ ^[0-9a-f]{40}$ ]]; then
  echo "usage: deploy.sh <40-character-commit-sha>" >&2
  exit 2
fi

root="$(cd "$(dirname "$0")" && pwd)"
cd "$root"
if [[ -n "$(git status --porcelain)" ]]; then
  echo "refusing deployment from a dirty worktree" >&2
  exit 1
fi
if ! grep -qx '# LOCK-PROVENANCE: ubuntu-24.04 python-3.11' backend/requirements.lock; then
  echo "refusing deployment: production Linux/Python 3.11 lock provenance is missing" >&2
  exit 1
fi
if [[ ! -f backend/.env ]]; then
  echo "refusing deployment: external backend/.env is missing" >&2
  exit 1
fi
while IFS= read -r _line || [[ -n "$_line" ]]; do
  [[ -z "$_line" || "$_line" =~ ^[[:space:]]*# ]] && continue
  _key="${_line%%=*}"
  _val="${_line#*=}"
  _key="${_key// /}"
  [[ -z "$_key" || ! "$_key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] && continue
  _val="${_val#\"}" ; _val="${_val%\"}"
  _val="${_val#\'}" ; _val="${_val%\'}"
  printf -v "$_key" '%s' "$_val" 2>/dev/null && export "$_key"
done < backend/.env

paused_for_deploy=0
keep_paused_on_failure() {
  local status
  status="$1"
  trap - EXIT
  if [[ "$status" -ne 0 && "$paused_for_deploy" -eq 1 ]]; then
    echo "deployment failed; ensuring claims remain paused" >&2
    (cd backend && ../venv/bin/python -m worker.deploy_gate pause) || true
  fi
  exit "$status"
}
trap 'keep_paused_on_failure "$?"' EXIT

wait_for_health() {
  local expected_state="$1"
  local attempts="${HEALTH_MAX_ATTEMPTS:-60}"
  local interval="${HEALTH_POLL_INTERVAL_SEC:-5}"
  local payload
  local attempt
  for ((attempt = 1; attempt <= attempts; attempt++)); do
    if payload="$(curl --fail --silent --show-error --max-time 10 "${HEALTH_URL:?HEALTH_URL is required}")"; then
      if printf '%s' "$payload" | venv/bin/python scripts/check_health_payload.py "$expected_state"; then
        return 0
      fi
    fi
    sleep "$interval"
  done
  echo "health readiness timed out while waiting for ${expected_state} state" >&2
  return 1
}

git fetch --prune origin
git cat-file -e "${sha}^{commit}"
approved_ref="${DEPLOY_APPROVED_REF:-origin/main}"
git rev-parse --verify "${approved_ref}^{commit}" >/dev/null
if ! git merge-base --is-ancestor "$sha" "$approved_ref"; then
  echo "refusing deployment: SHA is not reachable from approved ref ${approved_ref}" >&2
  exit 1
fi
(cd backend && ../venv/bin/python -m worker.deploy_gate pause)
paused_for_deploy=1
(cd backend && ../venv/bin/python -m worker.deploy_gate drain --timeout 1800)
sudo systemctl stop cosmetics-analyzer-worker
if systemctl is-active --quiet cosmetics-analyzer-worker; then
  echo "refusing deployment: worker did not stop" >&2
  exit 1
fi
git merge --ff-only "$sha"
test "$(git rev-parse HEAD)" = "$sha"
venv/bin/python -m pip install --requirement backend/requirements.lock
sudo install -m 0644 backend/worker/cosmetics-analyzer-worker.service /etc/systemd/system/cosmetics-analyzer-worker.service
sudo systemd-analyze verify /etc/systemd/system/cosmetics-analyzer-worker.service
sudo systemctl daemon-reload
sudo systemctl start cosmetics-analyzer-worker
systemctl is-active --quiet cosmetics-analyzer-worker
wait_for_health paused
(cd backend && ../venv/bin/python -m worker.deploy_gate resume)
wait_for_health ready
paused_for_deploy=0
trap - EXIT

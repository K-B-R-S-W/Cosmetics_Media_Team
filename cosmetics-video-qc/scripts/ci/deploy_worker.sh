#!/usr/bin/env bash
# Deploy the analysis worker image to the ONE stopped Fly Machine.
#
# Safety contract:
#   * build only, never `fly deploy` a release;
#   * update only the image, never pass --config;
#   * never start the Machine (--skip-start --yes);
#   * never force-stop a Machine that is running a job;
#   * never echo FLY_API_TOKEN or any other secret.
#
# All Fly calls can be replaced with a stub through FLY_BIN. Docker is used only
# for the registry-side `worker` label copy and can be replaced with DOCKER_BIN.

set -euo pipefail

FLY_BIN="${FLY_BIN:-flyctl}"
DOCKER_BIN="${DOCKER_BIN:-docker}"
FLY_APP="${FLY_APP:-cosmetics-media-worker}"
IMAGE_TAG="${IMAGE_TAG:-}"
GIT_SHA="${GIT_SHA:-}"
DRY_RUN="${DRY_RUN:-0}"
DEPLOY_WAIT_MIN="${DEPLOY_WAIT_MIN:-25}"
DEPLOY_POLL_SEC="${DEPLOY_POLL_SEC:-20}"
DEPLOY_WAIT_SEC="${DEPLOY_WAIT_SEC:-}"
GITHUB_STEP_SUMMARY="${GITHUB_STEP_SUMMARY:-}"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BACKEND="${ROOT}/backend"
FLY_CONFIG="${BACKEND}/fly.toml"

usage() {
  cat <<'USAGE'
Usage: deploy_worker.sh [options]

Options:
  --dry-run             Print the commands; call nothing.
  --image-tag TAG       Deploy an existing image tag; skip the build.
  --app APP             Fly app (default: cosmetics-media-worker).
  --fly-bin PATH        flyctl binary (default: flyctl).
  --docker-bin PATH     docker binary (default: docker).
  --wait-min MINUTES    Max wait for a running Machine to stop (default: 25).
  --help, -h            Show this help.

Environment:
  FLY_APP, FLY_API_TOKEN, GIT_SHA, IMAGE_TAG, DRY_RUN, DEPLOY_WAIT_MIN,
  DEPLOY_POLL_SEC, DEPLOY_WAIT_SEC, GITHUB_STEP_SUMMARY,
  FLY_BIN, DOCKER_BIN.

FLY_API_TOKEN is read by flyctl from the environment. It is never printed or
passed on a command line.
USAGE
}

die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

log() {
  printf '[deploy-worker] %s\n' "$*"
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --image-tag)
      [[ $# -ge 2 ]] || die "--image-tag needs a value"
      IMAGE_TAG="$2"
      shift 2
      ;;
    --app)
      [[ $# -ge 2 ]] || die "--app needs a value"
      FLY_APP="$2"
      shift 2
      ;;
    --fly-bin)
      [[ $# -ge 2 ]] || die "--fly-bin needs a value"
      FLY_BIN="$2"
      shift 2
      ;;
    --docker-bin)
      [[ $# -ge 2 ]] || die "--docker-bin needs a value"
      DOCKER_BIN="$2"
      shift 2
      ;;
    --wait-min)
      [[ $# -ge 2 ]] || die "--wait-min needs a value"
      DEPLOY_WAIT_MIN="$2"
      shift 2
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      die "unknown argument: $1"
      ;;
  esac
done

case "${DRY_RUN,,}" in
  1|true|yes) DRY_RUN=1 ;;
  *) DRY_RUN=0 ;;
esac

[[ -d "$BACKEND" ]] || die "backend directory not found: $BACKEND"
[[ -f "$FLY_CONFIG" ]] || die "live Fly config not found: $FLY_CONFIG"
[[ "$FLY_APP" =~ ^[a-z0-9][a-z0-9-]*$ ]] || die "invalid Fly app name: $FLY_APP"
[[ "$DEPLOY_WAIT_MIN" =~ ^[0-9]+$ ]] || die "DEPLOY_WAIT_MIN must be an integer"
[[ "$DEPLOY_POLL_SEC" =~ ^[0-9]+$ ]] || die "DEPLOY_POLL_SEC must be an integer"
(( DEPLOY_POLL_SEC > 0 )) || die "DEPLOY_POLL_SEC must be greater than 0"

if [[ -z "$DEPLOY_WAIT_SEC" ]]; then
  DEPLOY_WAIT_SEC=$(( DEPLOY_WAIT_MIN * 60 ))
fi
[[ "$DEPLOY_WAIT_SEC" =~ ^[0-9]+$ ]] || die "DEPLOY_WAIT_SEC must be an integer"
(( DEPLOY_WAIT_SEC > 0 )) || die "DEPLOY_WAIT_SEC must be greater than 0"

command -v python3 >/dev/null 2>&1 || die "python3 is required to read fly machine JSON"

if [[ -z "$GIT_SHA" ]]; then
  GIT_SHA="$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || true)"
fi

if [[ -n "$IMAGE_TAG" ]]; then
  if [[ "$IMAGE_TAG" == */* ]]; then
    NEW_IMAGE="$IMAGE_TAG"
    NEW_TAG="${IMAGE_TAG##*:}"
  else
    NEW_TAG="$IMAGE_TAG"
    NEW_IMAGE="registry.fly.io/$FLY_APP:$IMAGE_TAG"
  fi
  SKIP_BUILD=1
else
  [[ "$GIT_SHA" =~ ^[0-9a-f]{40}$ ]] || die "GIT_SHA must be a 40-character lowercase git SHA"
  NEW_TAG="sha-${GIT_SHA:0:12}"
  NEW_IMAGE="registry.fly.io/$FLY_APP:$NEW_TAG"
  SKIP_BUILD=0
fi

if [[ -z "$NEW_TAG" ]]; then
  die "could not determine an image tag"
fi

if (( DRY_RUN )); then
  log "DRY RUN: no Fly, Docker or registry call will be made"
  echo "Repository: ${ROOT}"
  echo "Fly app:    ${FLY_APP}"
  echo "New image:  ${NEW_IMAGE}"
  if (( SKIP_BUILD )); then
    echo "Build:      skipped (image_tag supplied)"
  else
    echo "Build:      (cd ${BACKEND} && ${FLY_BIN} deploy --remote-only --build-only --push --image-label ${NEW_TAG} --build-arg GIT_SHA=${GIT_SHA} --config fly.toml --app ${FLY_APP})"
  fi
  echo "Discover:   ${FLY_BIN} machine list --app ${FLY_APP} --json"
  echo "Update:     ${FLY_BIN} machine update <machine-id> --app ${FLY_APP} --image ${NEW_IMAGE} --skip-start --yes"
  echo "Verify:     ${FLY_BIN} machine list --app ${FLY_APP} --json"
  if (( ! SKIP_BUILD )); then
    echo "Worker tag: ${FLY_BIN} auth docker && ${DOCKER_BIN} buildx imagetools create --prefer-index=false --tag registry.fly.io/${FLY_APP}:worker ${NEW_IMAGE}"
  fi
  echo "Rollback:   ${FLY_BIN} machine update <machine-id> --app ${FLY_APP} --image <previous-image> --skip-start --yes"
  if [[ -n "$GITHUB_STEP_SUMMARY" ]]; then
    {
      echo "## Worker deploy (dry run)"
      echo ""
      echo "No Fly or Docker call was made. The image would be \`${NEW_IMAGE}\`."
    } >> "$GITHUB_STEP_SUMMARY"
  fi
  exit 0
fi

# Output that means a download or the builder connection dropped. Anything else
# (a bad lock file, a syntax error, a refused token) fails at once.
NETWORK_ERRORS='ReadTimeoutError|ConnectTimeoutError|Read timed out|ConnectionResetError|Connection reset by peer|Temporary failure in name resolution|TLS handshake timeout|i/o timeout|unexpected EOF'

build_image() {
  (
    cd "$BACKEND"
    "$FLY_BIN" deploy \
      --remote-only \
      --build-only \
      --push \
      --image-label "$NEW_TAG" \
      --build-arg "GIT_SHA=${GIT_SHA}" \
      --config fly.toml \
      --app "$FLY_APP"
  )
}

if (( ! SKIP_BUILD )); then
  log "building ${NEW_IMAGE} from ${BACKEND}"
  build_log="$(mktemp)"
  if ! build_image 2>&1 | tee "$build_log"; then
    grep -Eq "$NETWORK_ERRORS" "$build_log" || die "image build failed; not a network error, so not retried"
    log "WARNING: image build failed on a network error; retrying once"
    build_image || die "image build failed again after one network retry"
  fi
  rm -f "$build_log"
else
  log "skipping the build; using the supplied image tag ${NEW_TAG}"
fi

list_machines() {
  "$FLY_BIN" machine list --app "$FLY_APP" --json
}

select_worker_machine() {
  local machines_json="$1"
  printf '%s' "$machines_json" | python3 -c '
import json
import sys

data = json.load(sys.stdin)
if data is None:
    data = []
elif isinstance(data, dict):
    data = data.get("machines") or []
if not isinstance(data, list):
    raise SystemExit("machine list did not return a JSON list")

rows = []
for machine in data:
    config = machine.get("config") or {}
    metadata = config.get("metadata") or {}
    group = metadata.get("fly_process_group") or metadata.get("process_group") or ""
    rows.append((machine.get("id", ""), group, machine.get("state", "")))

workers = [row for row in rows if row[1] == "worker"]
if len(workers) != 1:
    print(
        "expected exactly one machine in process group \"worker\", found %d"
        % len(workers),
        file=sys.stderr,
    )
    for machine_id, group, state in rows:
        print(
            "  machine %s group=%r state=%s" % (machine_id, group, state),
            file=sys.stderr,
        )
    raise SystemExit(3)

print(workers[0][0])
'
}

machine_state() {
  local machines_json="$1"
  local machine_id="$2"
  printf '%s' "$machines_json" | python3 -c '
import json
import sys

machine_id = sys.argv[1]
data = json.load(sys.stdin)
if data is None:
    data = []
elif isinstance(data, dict):
    data = data.get("machines") or []
if not isinstance(data, list):
    print("machine list did not return a JSON list", file=sys.stderr)
    raise SystemExit(4)
machine = next((m for m in data if m.get("id") == machine_id), None)
if machine is None:
    print("machine %s disappeared from machine list" % machine_id, file=sys.stderr)
    raise SystemExit(4)
print(machine.get("state") or "")
' "$machine_id"
}

machine_probe() {
  local machines_json="$1"
  local machine_id="$2"
  printf '%s' "$machines_json" | python3 -c '
import json
import sys

machine_id = sys.argv[1]
data = json.load(sys.stdin)
if data is None:
    data = []
elif isinstance(data, dict):
    data = data.get("machines") or []
if not isinstance(data, list):
    print("machine list did not return a JSON list", file=sys.stderr)
    raise SystemExit(4)
machine = next((m for m in data if m.get("id") == machine_id), None)
if machine is None:
    print("machine %s disappeared from machine list" % machine_id, file=sys.stderr)
    raise SystemExit(4)

config = machine.get("config") or {}
metadata = config.get("metadata") or {}
restart = config.get("restart") or {}
image_ref = machine.get("image_ref") or {}
if not isinstance(image_ref, dict):
    image_ref = {}
image = config.get("image") or ""

ref_registry = image_ref.get("registry") or ""
ref_repository = image_ref.get("repository") or ""
ref_tag = image_ref.get("tag") or ""
if not image and ref_registry and ref_repository and ref_tag:
    image = "%s/%s:%s" % (ref_registry, ref_repository, ref_tag)

services = config.get("services")
if services is None:
    services = []

print(json.dumps({
    "id": machine.get("id", ""),
    "state": machine.get("state", ""),
    "image": image,
    "image_ref_tag": ref_tag,
    "image_ref_digest": image_ref.get("digest") or "",
    "restart": restart.get("policy") or "",
    "auto_destroy": bool(config.get("auto_destroy", False)),
    "services": services,
    "group": metadata.get("fly_process_group") or metadata.get("process_group") or "",
}))
' "$machine_id"
}

verify_machine() {
  local probe_json="$1"
  local expected_image="$2"
  printf '%s' "$probe_json" | python3 -c '
import json
import sys

probe = json.load(sys.stdin)
expected_image = sys.argv[1]
expected_tag = expected_image.rsplit(":", 1)[-1]

errors = []
if probe.get("image") != expected_image and probe.get("image_ref_tag") != expected_tag:
    errors.append(
        "image: expected %s, got %s"
        % (expected_image, probe.get("image") or probe.get("image_ref_tag") or "<missing>")
    )
if probe.get("state") != "stopped":
    errors.append("state: expected stopped, got %s" % (probe.get("state") or "<missing>"))
if probe.get("restart") not in ("no", "never"):
    errors.append(
        "restart policy: expected no/never, got %s" % (probe.get("restart") or "<missing>")
    )
if probe.get("auto_destroy") is not False:
    errors.append(
        "auto_destroy: expected false, got %s" % probe.get("auto_destroy")
    )
if probe.get("services"):
    errors.append("services: expected none, got %s" % json.dumps(probe.get("services")))
if probe.get("group") != "worker":
    errors.append(
        "process group: expected worker, got %s" % (probe.get("group") or "<missing>")
    )

if errors:
    print("VERIFY FAILED for machine %s" % probe.get("id", "<unknown>"), file=sys.stderr)
    for error in errors:
        print("  %s" % error, file=sys.stderr)
    print("  actual machine: %s" % json.dumps(probe, sort_keys=True), file=sys.stderr)
    raise SystemExit(5)

print("VERIFY OK for machine %s" % probe.get("id", "<unknown>"))
' "$expected_image"
}

machines_json="$(list_machines)"
[[ -n "$machines_json" ]] || die "machine list returned no JSON"
MACHINE_ID="$(select_worker_machine "$machines_json")"
log "selected machine ${MACHINE_ID} (process group worker)"

state="$(machine_state "$machines_json" "$MACHINE_ID")"
case "$state" in
  stopped)
    ;;
  started|starting|stopping)
    deadline=$(( $(date +%s) + DEPLOY_WAIT_SEC ))
    while :; do
      if (( $(date +%s) >= deadline )); then
        die "timed out after ${DEPLOY_WAIT_SEC}s waiting for machine ${MACHINE_ID} to stop (state=${state}); not force-stopping"
      fi
      log "machine ${MACHINE_ID} is ${state}; waiting ${DEPLOY_POLL_SEC}s for an idle stop"
      sleep "$DEPLOY_POLL_SEC"
      machines_json="$(list_machines)"
      state="$(machine_state "$machines_json" "$MACHINE_ID")"
      [[ "$state" == "stopped" ]] && break
      case "$state" in
        started|starting|stopping) ;;
        *)
          die "machine ${MACHINE_ID} entered state '${state}' while waiting; refusing to update"
          ;;
      esac
    done
    ;;
  *)
    die "machine ${MACHINE_ID} is in state '${state}'; refusing to update (expected stopped)"
    ;;
esac

machines_json="$(list_machines)"
probe_json="$(machine_probe "$machines_json" "$MACHINE_ID")"
PREVIOUS_IMAGE="$(printf '%s' "$probe_json" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("image") or "")')"
state="$(machine_state "$machines_json" "$MACHINE_ID")"
if [[ "$state" != "stopped" ]]; then
  die "machine ${MACHINE_ID} is '${state}' immediately before the update; refusing to update"
fi
if [[ -n "$PREVIOUS_IMAGE" ]]; then
  PREVIOUS_TAG="${PREVIOUS_IMAGE##*:}"
  ROLLBACK_CMD="flyctl machine update ${MACHINE_ID} --app ${FLY_APP} --image ${PREVIOUS_IMAGE} --skip-start --yes"
  log "previous image: ${PREVIOUS_IMAGE}"
else
  PREVIOUS_TAG="<previous-tag>"
  ROLLBACK_CMD="flyctl machine update ${MACHINE_ID} --app ${FLY_APP} --image <previous-image> --skip-start --yes"
  log "previous image: unknown (machine has no image string)"
fi
log "rollback command: ${ROLLBACK_CMD}"

log "updating machine ${MACHINE_ID} to ${NEW_IMAGE}"
update_attempt=1
while :; do
  if update_output="$("$FLY_BIN" machine update \
    "$MACHINE_ID" \
    --app "$FLY_APP" \
    --image "$NEW_IMAGE" \
    --skip-start \
    --yes 2>&1)"; then
    printf '%s\n' "$update_output"
    break
  fi
  printf '%s\n' "$update_output" >&2
  if [[ "$update_output" == *MANIFEST_UNKNOWN* ]] && (( update_attempt < 5 )); then
    log "machine update hit MANIFEST_UNKNOWN (attempt ${update_attempt}/5); retrying"
    # RUN 5l: five attempts. The registry publish race cleared on the second
    # invocation three deploys running, so three in-process attempts were not
    # enough. Back-off stays 15 s, 30 s, then capped at 30 s.
    back_off=$(( update_attempt * 15 ))
    if (( back_off > 30 )); then
      back_off=30
    fi
    sleep "$back_off"
    update_attempt=$(( update_attempt + 1 ))
    continue
  fi
  die "machine ${MACHINE_ID} was NOT changed (update failed: ${update_output}); rollback: ${ROLLBACK_CMD}"
done

machines_json="$(list_machines)"
probe_json="$(machine_probe "$machines_json" "$MACHINE_ID")"
verify_machine "$probe_json" "$NEW_IMAGE"

FINAL_STATE="$(printf '%s' "$probe_json" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("state") or "")')"

if (( SKIP_BUILD )); then
  WORKER_LABEL_STATUS="skipped (image_tag rollback)"
elif "$FLY_BIN" auth docker && "$DOCKER_BIN" buildx imagetools create \
  --prefer-index=false \
  --tag "registry.fly.io/${FLY_APP}:worker" \
  "$NEW_IMAGE"; then
  WORKER_LABEL_STATUS="worker label now points to ${NEW_IMAGE}"
  log "${WORKER_LABEL_STATUS}"
else
  WORKER_LABEL_STATUS="worker label was NOT moved; the machine runs ${NEW_TAG}; the sha tag is the source of truth"
  log "WARNING: ${WORKER_LABEL_STATUS}"
fi

log "deployed ${NEW_TAG}"
log "machine ${MACHINE_ID} final state: ${FINAL_STATE}"
log "rollback command: ${ROLLBACK_CMD}"

if [[ -n "$GITHUB_STEP_SUMMARY" ]]; then
  {
    echo "## Worker deploy"
    echo ""
    echo "| Field | Value |"
    echo "| --- | --- |"
    echo "| Image | \`${NEW_IMAGE}\` |"
    echo "| Previous image | \`${PREVIOUS_IMAGE:-unknown}\` |"
    echo "| Machine | \`${MACHINE_ID}\` |"
    echo "| Final state | \`${FINAL_STATE}\` |"
    echo "| Worker label | ${WORKER_LABEL_STATUS} |"
    echo "| Rollback | \`${ROLLBACK_CMD}\` |"
    echo ""
    echo "Rollback workflow: \`gh workflow run deploy-worker.yml -f image_tag=${PREVIOUS_TAG} -F dry_run=false\`"
  } >> "$GITHUB_STEP_SUMMARY"
fi

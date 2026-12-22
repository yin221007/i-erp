#!/usr/bin/env bash
set -Eeuo pipefail

IERP_RELEASE_ROOT="${IERP_RELEASE_ROOT:-/volume2/docker/ierp}"
IERP_ENV_FILE="${IERP_ENV_FILE:-$IERP_RELEASE_ROOT/.env}"
[[ -f "$IERP_ENV_FILE" ]] || {
  printf 'Maintenance environment file is missing\n' >&2
  exit 64
}

set -a
source "$IERP_ENV_FILE"
set +a

QUEUE_ROOT="${MAINTENANCE_QUEUE_PATH:?Set MAINTENANCE_QUEUE_PATH}"
APP_COMPOSE_FILE="${IERP_APP_COMPOSE_FILE:-$IERP_RELEASE_ROOT/deploy/docker-compose.green.yml}"
BACKUP_COMPOSE_FILE="${IERP_BACKUP_COMPOSE_FILE:-$IERP_RELEASE_ROOT/docker-compose.yml}"
BACKUP_IMAGE="${IERP_BACKUP_IMAGE:-ierp-backup}:${IERP_VERSION:?Set IERP_VERSION}"
EXECUTOR_LOCK="$QUEUE_ROOT/.executor.flock"

for directory in pending running completed failed status nonces; do
  mkdir -p "$QUEUE_ROOT/$directory"
done
chmod 700 "$QUEUE_ROOT" "$QUEUE_ROOT"/{pending,running,completed,failed,status,nonces}

# 内核锁随进程退出释放，断电后无需删除旧锁文件。
exec 9>"$EXECUTOR_LOCK"
if command -v flock >/dev/null; then
  flock -n 9 || { status=$?; [[ "$status" -eq 1 ]] && exit 0; exit "$status"; }
elif command -v python3 >/dev/null; then
  # 部分 DSM 没有 flock 命令。子进程锁定父进程持有的同一文件描述符。
  python3 -c 'import fcntl, sys
try:
    fcntl.flock(9, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    sys.exit(75)' || { status=$?; [[ "$status" -eq 75 ]] && exit 0; exit "$status"; }
else
  echo "Maintenance executor requires flock or python3" >&2
  exit 69
fi

write_status() {
  local state="$1"
  local phase="$2"
  local message="$3"
  local effective_backup_id="${4:-}"
  local backup_json="null"
  local temporary="$QUEUE_ROOT/status/.${job_id}.$$.tmp"
  if [[ -n "$effective_backup_id" ]]; then
    backup_json="\"$effective_backup_id\""
  fi
  umask 077
  printf '%s\n' \
    '{' \
    "  \"id\": \"$job_id\"," \
    "  \"operation\": \"$operation\"," \
    "  \"backupId\": $backup_json," \
    "  \"state\": \"$state\"," \
    "  \"phase\": \"$phase\"," \
    "  \"message\": \"$message\"," \
    "  \"updatedAt\": \"$(date -u +%Y-%m-%dT%H:%M:%SZ)\"" \
    '}' > "$temporary"
  mv "$temporary" "$QUEUE_ROOT/status/$job_id.json"
}

backup_compose() {
  docker compose --env-file "$IERP_ENV_FILE" -f "$BACKUP_COMPOSE_FILE" "$@"
}

run_manual_backup() {
  local generated_backup_id
  generated_backup_id="$(date -u +%Y%m%dT%H%M%SZ)-manual"
  write_status running backup "Creating verified manual backup" "$generated_backup_id"
  if ! backup_compose --profile backup run --rm \
      -e BACKUP_KIND=manual \
      -e "BACKUP_ID=$generated_backup_id" \
      backup; then
    return 1
  fi
  write_status completed complete "Manual backup completed" "$generated_backup_id"
}

run_guarded_restore() {
  export IERP_RELEASE_ROOT IERP_ENV_FILE
  export IERP_APP_COMPOSE_FILE="$APP_COMPOSE_FILE"
  export IERP_BACKUP_COMPOSE_FILE="$BACKUP_COMPOSE_FILE"
  export MAINTENANCE_QUEUE_PATH="$QUEUE_ROOT"
  export MAINTENANCE_JOB_ID="$job_id"
  export MAINTENANCE_OPERATION="$operation"
  export MAINTENANCE_BACKUP_ID="$backup_id"
  "$IERP_RELEASE_ROOT/scripts/maintenance-restore.sh"
}

shopt -s nullglob
# 持有独占锁时，上一进程遗留的 running 记录不能再次执行，尤其是整库恢复。
for interrupted in "$QUEUE_ROOT"/running/*.json; do
  job_file="$(basename "$interrupted")"
  job_id="${job_file%.json}"
  if [[ "$job_id" =~ ^[0-9a-fA-F-]{36}$ ]]; then
    if [[ -f "$QUEUE_ROOT/status/$job_file" ]] && /bin/grep -Eq '"state": "(completed|failed)"' "$QUEUE_ROOT/status/$job_file"; then
      if /bin/grep -q '"state": "completed"' "$QUEUE_ROOT/status/$job_file"; then
        mv "$interrupted" "$QUEUE_ROOT/completed/$job_file"
        continue
      fi
    else
      operation=backup
      if /bin/grep -Eq '"operation"[[:space:]]*:[[:space:]]*"restore"' "$interrupted"; then operation=restore; fi
      write_status failed interrupted "Executor interrupted; inspect the previous operation before retrying"
    fi
  fi
  mv "$interrupted" "$QUEUE_ROOT/failed/$job_file"
done
pending_jobs=("$QUEUE_ROOT"/pending/*.json)
(( ${#pending_jobs[@]} > 0 )) || exit 0
pending_job="${pending_jobs[0]}"
job_file="$(basename "$pending_job")"
if [[ ! "$job_file" =~ ^[0-9a-fA-F-]{36}\.json$ ]]; then
  mv "$pending_job" "$QUEUE_ROOT/failed/$job_file"
  exit 65
fi

running_job="$QUEUE_ROOT/running/$job_file"
mv "$pending_job" "$running_job"

if ! verification="$(
  docker run --rm \
    --entrypoint node \
    -e MAINTENANCE_JOB_SECRET \
    -e MAINTENANCE_QUEUE_ROOT=/queue \
    -v "$QUEUE_ROOT:/queue" \
    "$BACKUP_IMAGE" \
    /app/scripts/maintenance-job-cli.js \
    verify-and-consume "/queue/running/$job_file"
)"; then
  mv "$running_job" "$QUEUE_ROOT/failed/$job_file"
  exit 65
fi

IFS=$'\t' read -r job_id operation backup_id <<< "$verification"
case "$operation" in
  backup)
    if run_manual_backup; then
      mv "$running_job" "$QUEUE_ROOT/completed/$job_file"
    else
      write_status failed backup_failed "Manual backup failed"
      mv "$running_job" "$QUEUE_ROOT/failed/$job_file"
      exit 1
    fi
    ;;
  restore)
    if run_guarded_restore; then
      mv "$running_job" "$QUEUE_ROOT/completed/$job_file"
    else
      mv "$running_job" "$QUEUE_ROOT/failed/$job_file"
      exit 1
    fi
    ;;
  *)
    mv "$running_job" "$QUEUE_ROOT/failed/$job_file"
    exit 65
    ;;
esac

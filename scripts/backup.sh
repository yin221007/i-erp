#!/usr/bin/env bash
set -euo pipefail

required_variables=(
  BACKUP_ROOT
  UPLOADS_ROOT
  DB_HOST
  DB_USER
  DB_PASSWORD
  DB_NAME
)

for variable_name in "${required_variables[@]}"; do
  if [[ -z "${!variable_name:-}" ]]; then
    printf 'Missing required environment variable: %s\n' "$variable_name" >&2
    exit 64
  fi
done

MIN_FREE_BYTES="${MIN_FREE_BYTES:-21474836480}"
MIN_FREE_PERCENT="${MIN_FREE_PERCENT:-10}"
BACKUP_CAPACITY_BYTES="${BACKUP_CAPACITY_BYTES:-536870912000}"
BACKUP_KIND="${BACKUP_KIND:-daily}"
BACKUP_ID="${BACKUP_ID:-$(date -u +%Y%m%dT%H%M%SZ)-${BACKUP_KIND}}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/db-client-args.sh"

case "$BACKUP_KIND" in
  daily|upgrade|manual|pre-restore) ;;
  *)
    printf 'BACKUP_KIND must be daily, upgrade, manual, or pre-restore\n' >&2
    exit 64
    ;;
esac

if [[ ! "$BACKUP_ID" =~ ^[0-9]{8}T[0-9]{6}Z-(daily|upgrade|manual|pre-restore)$ ||
  "$BACKUP_ID" != *-"$BACKUP_KIND" ]]; then
  printf 'BACKUP_ID must be a UTC timestamp followed by BACKUP_KIND\n' >&2
  exit 64
fi

mkdir -p "$BACKUP_ROOT"
exec 9>"$BACKUP_ROOT/.backup.lockfile"
if ! flock -n 9; then
  printf 'Another backup is already running\n' >&2
  exit 75
fi

incomplete_directory="$BACKUP_ROOT/.incomplete-$BACKUP_ID"
final_directory="$BACKUP_ROOT/$BACKUP_ID"
completed=0
created_staging=0

cleanup() {
  status=$?
  if [[ "$completed" -ne 1 && "$created_staging" -eq 1 ]]; then
    rm -rf "$incomplete_directory"
  fi
  exit "$status"
}
trap cleanup EXIT INT TERM

read -r available_kilobytes used_percent < <(
  df -Pk "$BACKUP_ROOT" | awk 'NR == 2 { print $4, $5 }'
)
free_bytes=$((available_kilobytes * 1024))
free_percent=$((100 - ${used_percent%\%}))

if (( free_bytes < MIN_FREE_BYTES || free_percent < MIN_FREE_PERCENT )); then
  printf 'Backup refused: free space is below configured thresholds\n' >&2
  exit 78
fi

if [[ -e "$incomplete_directory" || -e "$final_directory" ]]; then
  printf 'Backup generation already exists: %s\n' "$BACKUP_ID" >&2
  exit 73
fi

umask 077
mkdir "$incomplete_directory"
created_staging=1

# 附件按唯一文件名写入。捕获期间有新增、替换或删除就放弃整批快照。
upload_tree() {
  find "$UPLOADS_ROOT" \
    \( -path "$UPLOADS_ROOT/.ierp-upload-chunks" -o -path "$UPLOADS_ROOT/.ierp-thumbnails" \) -prune -o \
    "$@"
}
upload_inventory() {
  # 目录时间能识别期间新增又移除的附件，避免两次文件列表看似相同。
  upload_tree -printf '%y\t%P\t%i\t%s\t%T@\t%C@\0' | LC_ALL=C sort -z
}
upload_inventory > "$incomplete_directory/.uploads-before"

MYSQL_PWD="$DB_PASSWORD" mariadb-dump \
  "${DB_CLIENT_ARGS[@]}" \
  --single-transaction \
  --skip-extended-insert \
  --quick \
  --routines \
  --events \
  --host="$DB_HOST" \
  --port="${DB_PORT:-3306}" \
  --user="$DB_USER" \
  "$DB_NAME" |
  gzip -1 > "$incomplete_directory/database.sql.gz"

tar \
  --create \
  --gzip \
  --exclude='./.ierp-upload-chunks' \
  --exclude='./.ierp-thumbnails' \
  --file="$incomplete_directory/uploads.tar.gz" \
  --directory="$UPLOADS_ROOT" \
  .

upload_file_count="$(upload_tree -type f -printf '.' | wc -c | tr -d ' ')"
upload_inventory > "$incomplete_directory/.uploads-after"
if ! cmp -s "$incomplete_directory/.uploads-before" "$incomplete_directory/.uploads-after"; then
  printf '附件在备份期间发生变化，本次快照未发布。\n' >&2
  exit 75
fi
rm -- "$incomplete_directory/.uploads-before" "$incomplete_directory/.uploads-after"

# 每行 INSERT 对应导出的一个数据行。数字取自同一个事务的转储，包含空表。
gzip -dc "$incomplete_directory/database.sql.gz" |
  LC_ALL=C awk -F'`' '
    /^CREATE TABLE `/ { if ($2 !~ /^[A-Za-z0-9_]+$/) exit 65; counts[$2] = 0 }
    /^INSERT INTO `/ { if (!($2 in counts)) exit 65; counts[$2]++ }
    END { if (!length(counts)) exit 65; for (table in counts) print table "\t" counts[table] }
  ' | LC_ALL=C sort > "$incomplete_directory/table-counts.tsv"

if [[ -n "${DEPLOY_ROOT:-}" && -d "$DEPLOY_ROOT" ]]; then
  deployment_files=()
  for file_name in docker-compose.yml nginx.conf; do
    if [[ -f "$DEPLOY_ROOT/$file_name" ]]; then
      deployment_files+=("$file_name")
    fi
  done
  if (( ${#deployment_files[@]} > 0 )); then
    tar \
      --create \
      --gzip \
      --file="$incomplete_directory/deployment.tar.gz" \
      --directory="$DEPLOY_ROOT" \
      "${deployment_files[@]}"
  fi
fi

# 策略是独立的恢复资料，不导出维护队列、认证信息和任务。
if [[ -n "${BACKUP_POLICY_DIR:-}" && -f "$BACKUP_POLICY_DIR/backup-policy.json" ]]; then
  cp -- "$BACKUP_POLICY_DIR/backup-policy.json" "$incomplete_directory/backup-policy.json"
fi

generation_size_bytes="$(
  du -sk "$incomplete_directory" |
    awk '{ print $1 * 1024 }'
)"
created_at="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

printf '%s\n' \
  '{' \
  "  \"id\": \"$BACKUP_ID\"," \
  "  \"kind\": \"$BACKUP_KIND\"," \
  '  "status": "complete",' \
  "  \"createdAt\": \"$created_at\"," \
  "  \"sizeBytes\": $generation_size_bytes," \
  "  \"uploadFileCount\": $upload_file_count" \
  '}' > "$incomplete_directory/metadata.json"

touch "$incomplete_directory/complete"
if [[ "$BACKUP_KIND" == "pre-restore" ]]; then
  touch "$incomplete_directory/locked"
fi
(
  cd "$incomplete_directory"
  sha256sum ./* > manifest.sha256
)

# 在发布和淘汰旧备份前逐项验证，失败不影响原有恢复点。
node "$SCRIPT_DIR/verify-recovery.mjs" "$incomplete_directory" --before-publish
mv "$incomplete_directory" "$final_directory"
completed=1

if ! BACKUP_CAPACITY_BYTES="$BACKUP_CAPACITY_BYTES" \
  BACKUP_ID="$BACKUP_ID" node "$SCRIPT_DIR/apply-backup-retention.js" "$BACKUP_ROOT"; then
  rm -rf "$final_directory"
  printf 'New backup was removed because the capacity limit cannot be met\n' >&2
  exit 78
fi

if [[ ! -d "$final_directory" ]]; then
  printf 'New backup was removed to enforce the capacity limit\n' >&2
  exit 78
fi

printf 'Backup completed: %s\n' "$final_directory"

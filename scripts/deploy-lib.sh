#!/usr/bin/env bash

DEPLOY_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$DEPLOY_LIB_DIR/db-client-args.sh"
source "$DEPLOY_LIB_DIR/backup-manifest.sh"

log() {
  printf '[%s] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"
}

die() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

require_env() {
  local name
  for name in "$@"; do
    [[ -n "${!name:-}" ]] || die "Missing required environment variable: $name"
  done
}

require_command() {
  local name
  for name in "$@"; do
    command -v "$name" >/dev/null 2>&1 || die "Required command not found: $name"
  done
}

database_image() {
  printf '%s:%s' \
    "${IERP_BACKUP_IMAGE:-ierp-backup}" \
    "${IERP_VERSION:?IERP_VERSION is required}"
}

db_client() {
  MYSQL_PWD="$DB_PASSWORD" docker run --rm -i \
    --env MYSQL_PWD \
    --entrypoint mariadb \
    "$(database_image)" \
    "${DB_CLIENT_ARGS[@]}" \
    --host="$DB_HOST" \
    --port="${DB_PORT:-3306}" \
    --user="$DB_USER" \
    "$@"
}

db_dump() {
  MYSQL_PWD="$DB_PASSWORD" docker run --rm \
    --env MYSQL_PWD \
    --entrypoint mariadb-dump \
    "$(database_image)" \
    "${DB_CLIENT_ARGS[@]}" \
    --host="$DB_HOST" \
    --port="${DB_PORT:-3306}" \
    --user="$DB_USER" \
    "$@"
}

verify_snapshot() {
  local snapshot_dir="$1"
  local required_file
  [[ -d "$snapshot_dir" && ! -L "$snapshot_dir" ]] || die "Snapshot directory not found: $snapshot_dir"
  for required_file in \
    complete \
    metadata.json \
    database.sql.gz \
    uploads.tar.gz \
    table-counts.tsv \
    manifest.sha256; do
    [[ -f "$snapshot_dir/$required_file" ]] ||
      die "Snapshot is incomplete: missing $required_file"
  done
  (
    cd "$snapshot_dir" || exit 65
    validate_snapshot_manifest || { printf 'Snapshot manifest incomplete or unsafe\n' >&2; exit 65; }
    sha256sum --check manifest.sha256
  )
}

manifest_digest() {
  sha256sum "$1/manifest.sha256" | awk '{ print $1 }'
}

verify_restore_drill() {
  local snapshot_dir="$1"
  local marker="$snapshot_dir/restore-drill.ok"
  local expected_digest
  verify_snapshot "$snapshot_dir"
  [[ -f "$marker" ]] || die "Restore drill marker is missing: $marker"
  grep -qx 'status=success' "$marker" ||
    die "Restore drill marker does not report success"
  expected_digest="$(manifest_digest "$snapshot_dir")"
  grep -qx "manifest_sha256=$expected_digest" "$marker" ||
    die "Restore drill marker does not match the current snapshot manifest"
}

compose_with_clean_env_file() {
  local env_file="$1"
  shift

  [[ -f "$env_file" ]] || die "Compose environment file does not exist: $env_file"

  # Compose gives exported shell variables precedence over --env-file. Run the
  # preserved stack in a subshell with every variable declared by its own env
  # file unset, so a candidate release cannot leak its image tag or paths into
  # rollback/restart operations.
  (
    local variable_name
    while IFS= read -r variable_name; do
      unset "$variable_name"
    done < <(
      sed -nE \
        's/^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*)=.*/\2/p' \
        "$env_file"
    )
    docker compose --env-file "$env_file" "$@"
  )
}

confirm_gate() {
  local variable_name="$1"
  local expected_value="$2"
  local prompt="$3"
  local actual_value="${!variable_name:-}"

  if [[ "$actual_value" == "$expected_value" ]]; then
    return 0
  fi
  if [[ ! -t 0 ]]; then
    die "$variable_name must equal $expected_value"
  fi
  printf '%s\nType %s to continue: ' "$prompt" "$expected_value"
  read -r actual_value
  [[ "$actual_value" == "$expected_value" ]] ||
    die "Confirmation did not match"
}

wait_for_health() {
  local url="$1"
  local attempts="${2:-30}"
  local attempt
  for ((attempt = 1; attempt <= attempts; attempt += 1)); do
    if curl --fail --silent --show-error "$url" >/dev/null; then
      return 0
    fi
    sleep 2
  done
  die "Health check did not become ready: $url"
}

# 旧快照可能早于持久会话表，恢复其中的账号无需重建口令。
revoke_restored_sessions() {
  local database="$1" exists
  exists="$(db_client --batch --skip-column-names "$database" \
    --execute="SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'auth_sessions'")" || return 1
  case "$exists" in
    0) return 0 ;;
    1) db_client "$database" --execute="UPDATE auth_sessions SET revoked_at = CURRENT_TIMESTAMP WHERE revoked_at IS NULL" ;;
    *) return 1 ;;
  esac
}

database_count() {
  local database_name="$1"
  local table_name="$2"
  db_client \
    --batch \
    --skip-column-names \
    "$database_name" \
    --execute="SELECT COUNT(*) FROM \`$table_name\`"
}

expected_table_count_delta() {
  local table_name="$1"
  local specification="${EXPECTED_TABLE_COUNT_DELTAS:-}"
  local entry configured_table configured_delta matched_delta=""
  local -a entries

  [[ -n "$specification" ]] || {
    printf '0'
    return 0
  }

  IFS=',' read -r -a entries <<< "$specification"
  for entry in "${entries[@]}"; do
    [[ "$entry" =~ ^([A-Za-z0-9_]+)=(-?[0-9]+)$ ]] ||
      die "Invalid expected table count delta: $entry"
    configured_table="${BASH_REMATCH[1]}"
    configured_delta="${BASH_REMATCH[2]}"
    if [[ "$configured_table" == "$table_name" ]]; then
      [[ -z "$matched_delta" ]] ||
        die "Duplicate expected table count delta for $table_name"
      matched_delta="$configured_delta"
    fi
  done

  printf '%s' "${matched_delta:-0}"
}

compare_table_counts() {
  local snapshot_dir="$1"
  local database_name="$2"
  local table_name expected_count actual_count expected_delta adjusted_count
  while IFS=$'\t' read -r table_name expected_count; do
    [[ "$table_name" =~ ^[A-Za-z0-9_]+$ ]] ||
      die "Invalid table name in snapshot: $table_name"
    [[ "$expected_count" =~ ^[0-9]+$ ]] ||
      die "Invalid table count for $table_name"
    expected_delta="$(expected_table_count_delta "$table_name")"
    adjusted_count="$((expected_count + expected_delta))"
    [[ "$adjusted_count" -ge 0 ]] ||
      die "Expected table count for $table_name cannot be negative"
    actual_count="$(database_count "$database_name" "$table_name")"
    [[ "$actual_count" == "$adjusted_count" ]] ||
      die "Table count mismatch for $table_name: expected $adjusted_count (snapshot $expected_count + migration delta $expected_delta), got $actual_count"
  done < "$snapshot_dir/table-counts.tsv"
}

expected_upload_count() {
  local snapshot_dir="$1"
  docker run --rm --entrypoint node \
    --volume "$snapshot_dir:/snapshot:ro" \
    "$(database_image)" \
    -e "
    const metadata = JSON.parse(require('fs').readFileSync('/snapshot/metadata.json', 'utf8'));
    if (!Number.isSafeInteger(metadata.uploadFileCount) || metadata.uploadFileCount < 0) {
      process.exit(65);
    }
    process.stdout.write(String(metadata.uploadFileCount));
  "
}

compare_upload_count() {
  local snapshot_dir="$1"
  local uploads_dir="$2"
  local expected_count actual_count
  expected_count="$(expected_upload_count "$snapshot_dir")"
  actual_count="$(
    find "$uploads_dir" \
      \( \
        -path "$uploads_dir/.ierp-upload-chunks" -o \
        -path "$uploads_dir/.ierp-thumbnails" \
      \) -prune -o \
      -type f -print |
      wc -l |
      tr -d ' '
  )"
  [[ "$actual_count" == "$expected_count" ]] ||
    die "Upload count mismatch: expected $expected_count, got $actual_count"
}

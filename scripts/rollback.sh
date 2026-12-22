#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/deploy-lib.sh"

GREEN_PRODUCTION_PROJECT="${GREEN_PRODUCTION_PROJECT:-deploy}"
GREEN_FRONTEND_CONTAINER="${GREEN_FRONTEND_CONTAINER:-ierp-green-frontend}"
GREEN_BACKEND_CONTAINER="${GREEN_BACKEND_CONTAINER:-ierp-green-backend}"
GREEN_NETWORK_NAME="${GREEN_NETWORK_NAME:-ierp-green-net}"
GREEN_FRONTEND_PORT="${GREEN_FRONTEND_PORT:-10667}"

# STEP 1: verify_snapshot
# STEP 2: stop_green_stack
# STEP 3: restore_database
# STEP 4: restore_uploads
# STEP 5: start_old_stack

stop_green_stack() {
  log "Stopping green containers"
  local container existing
  existing="$(docker ps -a --format '{{.Names}}')" || return 1
  for container in "$GREEN_FRONTEND_CONTAINER" "$GREEN_BACKEND_CONTAINER"; do
    if grep -Fxq -- "$container" <<< "$existing"; then
      docker stop "$container" >/dev/null || return 1
    fi
  done
}

quarantine_failed_database() {
  local quarantine_root="$1"
  umask 077
  mkdir -p "$quarantine_root"
  if ! db_dump \
      --single-transaction \
      --quick \
      "$DB_NAME" |
      gzip -1 > "$quarantine_root/failed-database.sql.gz.part"; then
    rm -f "$quarantine_root/failed-database.sql.gz.part"
    return 1
  fi
  gzip -t "$quarantine_root/failed-database.sql.gz.part" || return 1
  mv "$quarantine_root/failed-database.sql.gz.part" "$quarantine_root/failed-database.sql.gz"
}

restore_database() {
  [[ "$DB_NAME" =~ ^[A-Za-z0-9_]+$ ]] ||
    die "DB_NAME contains unsupported characters"
  log "Restoring database $DB_NAME from $(basename "$ROLLBACK_SNAPSHOT")"
  db_client \
    --execute="DROP DATABASE IF EXISTS \`$DB_NAME\`; CREATE DATABASE \`$DB_NAME\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
  gzip -dc "$ROLLBACK_SNAPSHOT/database.sql.gz" |
    db_client \
      "$DB_NAME"
  EXPECTED_TABLE_COUNT_DELTAS="" compare_table_counts "$ROLLBACK_SNAPSHOT" "$DB_NAME"
  revoke_restored_sessions "$DB_NAME"
}

restore_uploads() {
  local timestamp staging failed_path
  timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
  staging="${UPLOADS_PATH}.restore-staging-${timestamp}"
  failed_path="${UPLOADS_PATH}.failed-${timestamp}"
  mkdir -p "$staging"
  tar -xzf "$ROLLBACK_SNAPSHOT/uploads.tar.gz" -C "$staging"
  compare_upload_count "$ROLLBACK_SNAPSHOT" "$staging"
  mv "$UPLOADS_PATH" "$failed_path"
  if ! mv "$staging" "$UPLOADS_PATH"; then
    mv "$failed_path" "$UPLOADS_PATH"
    die "Could not promote restored uploads; original uploads were put back"
  fi
  log "Failed-version uploads retained at $failed_path"
}

start_old_stack() {
  log "Starting preserved old stack"
  GREEN_DB_NAME="$DB_NAME" \
  GREEN_UPLOADS_PATH="$UPLOADS_PATH" \
  GREEN_MAINTENANCE_QUEUE_PATH="$MAINTENANCE_QUEUE_PATH" \
  GREEN_BACKEND_CONTAINER="$GREEN_BACKEND_CONTAINER" \
  GREEN_FRONTEND_CONTAINER="$GREEN_FRONTEND_CONTAINER" \
  GREEN_NETWORK_NAME="$GREEN_NETWORK_NAME" \
  GREEN_FRONTEND_PORT="$GREEN_FRONTEND_PORT" \
  BACKUP_PATH="$BACKUP_ROOT" \
    compose_with_clean_env_file \
      "$OLD_ENV_FILE" -p "$GREEN_PRODUCTION_PROJECT" \
      -f "$OLD_COMPOSE_FILE" up -d
  if [[ -n "${OLD_HEALTH_URL:-}" ]]; then
    wait_for_health "$OLD_HEALTH_URL" 30
  fi
}

main() {
  require_env \
    IERP_VERSION ROLLBACK_SNAPSHOT DB_HOST DB_USER DB_PASSWORD DB_NAME \
    UPLOADS_PATH MAINTENANCE_QUEUE_PATH OLD_COMPOSE_FILE OLD_ENV_FILE BACKUP_ROOT
  [[ -f "$OLD_COMPOSE_FILE" ]] || die "Old Compose file does not exist"
  [[ -f "$OLD_ENV_FILE" ]] || die "Old environment file does not exist"
  verify_snapshot "$ROLLBACK_SNAPSHOT"

  if [[ "${1:-}" == "--check-only" ]]; then
    log "Rollback snapshot is valid"
    return 0
  fi

  require_command docker gzip tar sha256sum find
  confirm_gate \
    ROLLBACK_CONFIRMATION \
    "restore-$(basename "$ROLLBACK_SNAPSHOT")" \
    "This will replace the production database and uploads with the named snapshot."

  stop_green_stack
  compose_with_clean_env_file \
    "$OLD_ENV_FILE" -f "$OLD_COMPOSE_FILE" stop

  quarantine_root="$BACKUP_ROOT/failed-rollbacks/$(date -u +%Y%m%dT%H%M%SZ)"
  quarantine_failed_database "$quarantine_root" ||
    die "Current database could not be preserved. Production data was not overwritten."
  restore_database
  restore_uploads
  start_old_stack

  printf 'Change Lucky upstream back to the preserved old-stack port, then verify HTTPS login.\n'
  if [[ "${SKIP_LUCKY_CONFIRMATION:-0}" != "1" ]]; then
    confirm_gate \
      LUCKY_ROLLBACK_CONFIRMATION \
      confirmed \
      "Confirm Lucky targets the old stack and the original accounts can log in."
  fi
  log "Rollback completed. Failed-version database dump: $quarantine_root"
}

main "$@"

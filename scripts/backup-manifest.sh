#!/usr/bin/env bash

# 在快照目录内调用。先检查清单覆盖范围与路径，再允许 sha256sum 打开文件。
validate_snapshot_manifest() {
  local line name required seen=" "
  local pattern='^[0-9a-f]{64}  (\./)?([A-Za-z0-9][A-Za-z0-9._-]*)$'
  [[ -f manifest.sha256 && ! -L manifest.sha256 ]] || return 1
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" =~ $pattern ]] || return 1
    name="${BASH_REMATCH[2]}"
    [[ "$name" != manifest.sha256 && -f "$name" && ! -L "$name" ]] || return 1
    [[ "$seen" != *" $name "* ]] || return 1
    seen+="$name "
  done < manifest.sha256
  for required in complete metadata.json table-counts.tsv database.sql.gz uploads.tar.gz; do
    [[ "$seen" == *" $required "* ]] || return 1
  done
}

#!/bin/sh
set -eu
umask 077
export PGPASSWORD="$POSTGRES_PASSWORD"
interval="${FLASH_BACKUP_INTERVAL:-15}"
case "$interval" in ''|*[!0-9]*|0) echo 'Backup interval must be a positive integer' >&2; exit 2;; esac

backup() (
    dir=${BACKUP_DIR:-/backup}
    id="backup-$(date -u +%Y%m%dT%H%M%SZ)-$$"
    lock="$dir/.backup-lock"
    if ! mkdir "$lock"; then echo "$(date -u +%FT%TZ) backup overlap or stale lock" >&2; exit 1; fi
    stage=
    trap 'if [ -n "$stage" ]; then rm -f "$stage/$id.dump" "$stage/$id.sha256" "$stage/$id.meta.json"; rmdir "$stage"; fi; rmdir "$lock"' EXIT
    stage=$(mktemp -d "$dir/.pending.XXXXXX")
    start=$(date -u +%Y-%m-%dT%H:%M:%SZ)
    epoch=$(date +%s)
    identity=$(psql -XAt -h "$PGHOST" -U postgres -d flashsale_db -v ON_ERROR_STOP=1 \
        -c "SELECT system_identifier FROM pg_control_system() WHERE NOT pg_is_in_recovery()")
    test -n "$identity"
    pg_dump -h "$PGHOST" -U postgres -d flashsale_db --format=custom --no-owner --no-acl --file="$stage/$id.dump"
    pg_restore --list "$stage/$id.dump" > /dev/null
    end=$(date -u +%Y-%m-%dT%H:%M:%SZ)
    size=$(wc -c < "$stage/$id.dump" | tr -d ' ')
    (cd "$stage" && sha256sum "$id.dump" > "$id.sha256")
    printf '{"id":"%s","snapshotStart":"%s","completedAt":"%s","writerSystemId":"%s","database":"flashsale_db","schema":"atomic-cart-v1","format":"pg_dump-custom","size":%s,"state":"verified-list-and-hash"}\n' \
        "$id" "$start" "$end" "$identity" "$size" > "$stage/$id.meta.json"
    for extension in dump sha256 meta.json; do
        test ! -e "$dir/$id.$extension" || exit 1
        mv "$stage/$id.$extension" "$dir/$id.$extension"
    done
    printf '%s ready %s duration_seconds=%s target_interval=%s\n' "$end" "$id" "$(($(date +%s) - epoch))" "$interval"
)

if [ "${1:-}" = once ]; then backup; exit; fi
while :; do
    start=$(date +%s)
    backup || echo "$(date -u +%FT%TZ) backup failed" >&2
    left=$((interval - ($(date +%s) - start)))
    if [ "$left" -gt 0 ]; then sleep "$left"; else echo "$(date -u +%FT%TZ) backup exceeded cadence" >&2; fi
done

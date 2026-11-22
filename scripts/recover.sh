#!/bin/sh
set -eu
id=${1:?Provide verified backup ID}
case "$id" in backup-*[!a-zA-Z0-9-]*|*[!a-zA-Z0-9-]*) exit 2;; backup-*) ;; *) exit 2;; esac
test "${RESTORE_FRESH_WRITER:-}" = "yes"
export PGPASSWORD="$POSTGRES_PASSWORD"
cd /backup
test -s "$id.meta.json"
grep -Fq "\"id\":\"$id\"" "$id.meta.json"
grep -Fq '"schema":"atomic-cart-v1"' "$id.meta.json"
expected=$(awk -v name="$id.dump" 'NF == 2 && $2 == name && length($1) == 64 {print $1}' "$id.sha256")
observed=$(sha256sum "$id.dump" | cut -d ' ' -f1)
test "$observed" = "$expected"
pg_restore --list "$id.dump" > /dev/null
empty=$(psql -XAt -U postgres -d flashsale_db -v ON_ERROR_STOP=1 -c \
    "SELECT NOT pg_is_in_recovery() AND NOT EXISTS (SELECT FROM pg_tables WHERE schemaname='public')")
test "$empty" = "t"
pg_restore -U postgres -d flashsale_db --no-owner --no-acl --single-transaction --exit-on-error "$id.dump"
printf 'Restored %s SHA256=%s\n' "$id" "$observed"

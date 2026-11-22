#!/bin/sh
set -eu
umask 077
case "$1" in
archive)
  src=$2
  name=$3
  case "$name" in *[!0-9A-Za-z.]*|'') exit 2;; esac
  target="/archive/$name"
  if test -e "$target"; then cmp "$src" "$target"; else
    cp "$src" "$target.tmp"
    sync "$target.tmp"
    mv "$target.tmp" "$target"
  fi
  cd /archive
  sha256sum "$name" > "$name.sha256.tmp"
  mv "$name.sha256.tmp" "$name.sha256"
  sync
  ;;
fetch)
  (cd /archive && sha256sum -c "$2.sha256" >/dev/null) && cp "/archive/$2" "$3"
  ;;
base)
  test ! -e /archive/base.tar
  dir=$(mktemp -d)
  test "$(df -Pk /archive | awk 'END {print $4}')" -gt 524288
  date -u '+started=%Y-%m-%dT%H:%M:%SZ' > /archive/base-info.tmp
  pg_basebackup -U postgres -D "$dir" --checkpoint=fast -X stream
  pg_verifybackup "$dir"
  pg_controldata "$dir" | grep -E 'system identifier|TimeLineID' >> /archive/base-info.tmp
  cat "$dir/backup_label" >> /archive/base-info.tmp
  date -u '+verified=%Y-%m-%dT%H:%M:%SZ' >> /archive/base-info.tmp
  mv /archive/base-info.tmp /archive/base-info.txt
  cp "$dir/backup_manifest" /archive/physical-manifest.json
  tar -C "$dir" -cf /archive/base.tar.tmp .
  mv /archive/base.tar.tmp /archive/base.tar
  cd /archive
  sha256sum base.tar > base.sha256
  ;;
restore)
  test -z "$(ls -A "$PGDATA")"
  cd /archive
  sha256sum -c base.sha256
  tar -xf base.tar -C "$PGDATA"
  pg_verifybackup "$PGDATA"
  touch "$PGDATA/recovery.signal"
  chown -R postgres:postgres "$PGDATA"
  chmod 700 "$PGDATA"
  exec docker-entrypoint.sh postgres -c "restore_command=sh /wal.sh fetch %f %p" \
    -c recovery_target_name=cycle_boundary -c recovery_target_timeline=current \
    -c recovery_target_action=promote -c archive_mode=off -c max_wal_senders=8
  ;;
*) exit 2;;
esac

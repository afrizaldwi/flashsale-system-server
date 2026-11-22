#!/bin/sh
set -eu
umask 077
case "$REPLICA_ID:$REPLICA_SOURCE" in
    *[!a-zA-Z0-9_.:-]*|:*|*:) echo 'Invalid replica identity or host' >&2; exit 2;;
esac
install -d -m 700 -o postgres -g postgres "$PGDATA"
if [ ! -s "$PGDATA/PG_VERSION" ]; then
    if [ -n "$(ls -A "$PGDATA")" ]; then
        echo 'Replica volume contains an incomplete bootstrap; use a fresh explicitly authorized volume.' >&2
        exit 1
    fi
    export PGPASSWORD="$POSTGRES_PASSWORD"
    pg_basebackup --host="$REPLICA_SOURCE" --username=postgres --pgdata="$PGDATA" --wal-method=stream --checkpoint=fast
    unset PGPASSWORD
    touch "$PGDATA/standby.signal"
    password=$(printf '%s' "$POSTGRES_PASSWORD" | sed 's/[\\:]/\\&/g')
    printf '%s:5432:replication:postgres:%s\n' "$REPLICA_SOURCE" "$password" > "$PGDATA/primary.pgpass"
    printf "\nprimary_conninfo = 'host=%s user=postgres passfile=%s/primary.pgpass application_name=%s'\n" \
        "$REPLICA_SOURCE" "$PGDATA" "$REPLICA_ID" >> "$PGDATA/postgresql.auto.conf"
    chown -R postgres:postgres "$PGDATA"
fi
exec docker-entrypoint.sh postgres -c hot_standby=on -c max_wal_senders=8 -c wal_keep_size=128MB

#!/bin/sh
set -eu
umask 077

: "${SHARD_ID:?SHARD_ID required}"
: "${SITE_NAME:?SITE_NAME required}"
: "${NODE_NAME:?NODE_NAME required}"
: "${NODE_ROLE:?NODE_ROLE required (primary|standby)}"
: "${POSTGRES_PASSWORD:?POSTGRES_PASSWORD required}"

case "$SHARD_ID:$SITE_NAME:$NODE_NAME" in
    *[!a-zA-Z0-9_:-]*|:*|*:) echo "Invalid shard/site/node identifier" >&2; exit 2;;
esac

if [ -f "$PGDATA/.fenced" ]; then
    echo "FENCING REFUSAL: $NODE_NAME ($SHARD_ID/$SITE_NAME) is explicitly fenced and cannot start writable." >&2
    exit 78
fi

WAL_ARCHIVE_DIR="/recovery-wal/${SHARD_ID}"
mkdir -p "$WAL_ARCHIVE_DIR"
chown -R postgres:postgres "$WAL_ARCHIVE_DIR" 2>/dev/null || true

install -d -m 700 -o postgres -g postgres "$PGDATA"

if [ "$NODE_ROLE" = "standby" ] && [ ! -s "$PGDATA/PG_VERSION" ]; then
    : "${PRIMARY_HOST:?PRIMARY_HOST required for standby bootstrap}"
    if [ -n "$(ls -A "$PGDATA")" ]; then
        echo "Standby volume contains incomplete bootstrap; refusing overwrite." >&2
        exit 1
    fi
    export PGPASSWORD="$POSTGRES_PASSWORD"
    tries=0
    until pg_isready -h "$PRIMARY_HOST" -U postgres -d flashsale_db >/dev/null 2>&1; do
        tries=$((tries + 1))
        if [ "$tries" -ge 60 ]; then
            echo "Timed out waiting for primary $PRIMARY_HOST" >&2
            exit 1
        fi
        sleep 1
    done
    pg_basebackup --host="$PRIMARY_HOST" --username=postgres --pgdata="$PGDATA" --wal-method=stream --checkpoint=fast
    unset PGPASSWORD
    touch "$PGDATA/standby.signal"
    escaped_pw=$(printf '%s' "$POSTGRES_PASSWORD" | sed 's/[\\:]/\\&/g')
    printf '%s:5432:replication:postgres:%s\n' "$PRIMARY_HOST" "$escaped_pw" > "$PGDATA/primary.pgpass"
    chmod 600 "$PGDATA/primary.pgpass"
    printf "\nprimary_conninfo = 'host=%s user=postgres passfile=%s/primary.pgpass application_name=%s'\n" \
        "$PRIMARY_HOST" "$PGDATA" "$NODE_NAME" >> "$PGDATA/postgresql.auto.conf"
    chown -R postgres:postgres "$PGDATA"
fi

ARCHIVE_CMD="cp %p ${WAL_ARCHIVE_DIR}/%f.tmp && sha256sum ${WAL_ARCHIVE_DIR}/%f.tmp | awk '{print \$1 \"  %f\"}' > ${WAL_ARCHIVE_DIR}/%f.sha256.tmp && mv ${WAL_ARCHIVE_DIR}/%f.tmp ${WAL_ARCHIVE_DIR}/%f && mv ${WAL_ARCHIVE_DIR}/%f.sha256.tmp ${WAL_ARCHIVE_DIR}/%f.sha256"

# Note: synchronous_standby_names is managed dynamically via ALTER SYSTEM (postgresql.auto.conf)
# after initial schema bootstrap and cross-site standby catch-up, avoiding initdb deadlock and preserving DR fencing state.
exec docker-entrypoint.sh postgres \
    -c wal_level=replica \
    -c wal_log_hints=on \
    -c hot_standby=on \
    -c max_wal_senders=10 \
    -c max_replication_slots=10 \
    -c wal_keep_size=256MB \
    -c max_slot_wal_keep_size=512MB \
    -c max_connections=150 \
    -c superuser_reserved_connections=5 \
    -c synchronous_commit=on \
    -c archive_mode=on \
    -c archive_timeout=30 \
    -c "archive_command=${ARCHIVE_CMD}" \
    -c shared_buffers=128MB \
    -c checkpoint_timeout=10min \
    -c track_io_timing=on \
    -c track_wal_io_timing=on

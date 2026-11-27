#!/bin/sh
set -eu
umask 077

: "${SHARD_ID:?SHARD_ID required}"
: "${SITE_NAME:?SITE_NAME required}"
: "${PG_NODE_0_HOST:?PG_NODE_0_HOST required}"
: "${PG_NODE_1_HOST:?PG_NODE_1_HOST required}"
: "${PG_PASSWORD:?PG_PASSWORD required}"
: "${PCP_USER:=pcpadmin}"
: "${PCP_PASSWORD:=${PG_PASSWORD}}"

PGPOOL_DIR=/etc/pgpool
RUN_DIR=/var/run/pgpool
mkdir -p "$PGPOOL_DIR" "$RUN_DIR"
rm -f "$RUN_DIR"/pgpool.pid "$RUN_DIR"/.s.PGSQL.*

# Generate MD5 auth for PCP user
PCP_MD5=$(printf '%s' "$PCP_PASSWORD" | md5sum | awk '{print $1}')
printf '%s:%s\n' "$PCP_USER" "$PCP_MD5" > "$PGPOOL_DIR/pcp.conf"

# Generate pool_passwd with clear-text or AES/MD5? Pgpool supports TEXT<password> when allow_clear_text_frontend_auth=off?
# Wait: with scram-sha-256 backend and allow_clear_text_frontend_auth=on + enable_pool_hba=off,
# Pgpool requests plaintext from client and authenticates via SCRAM to PG16 backend!
# Also keep pool_passwd empty or populated for safety.
: > "$PGPOOL_DIR/pool_passwd"

NUM_CHILDREN="${PGPOOL_NUM_INIT_CHILDREN:-64}"
MIN_SPARE="${PGPOOL_MIN_SPARE_CHILDREN:-12}"
MAX_SPARE="${PGPOOL_MAX_SPARE_CHILDREN:-24}"
MAX_POOL="${PGPOOL_MAX_POOL:-2}"
DELAY_THRESHOLD="${PGPOOL_DELAY_THRESHOLD:-1048576}"

cat > "$PGPOOL_DIR/pgpool.conf" <<EOF
listen_addresses = '*'
port = 5432
socket_dir = '${RUN_DIR}'
pcp_listen_addresses = '*'
pcp_port = 9898
pcp_socket_dir = '${RUN_DIR}'

backend_clustering_mode = 'streaming_replication'

backend_hostname0 = '${PG_NODE_0_HOST}'
backend_port0 = 5432
backend_weight0 = 1
backend_flag0 = 'ALLOW_TO_FAILOVER'

backend_hostname1 = '${PG_NODE_1_HOST}'
backend_port1 = 5432
backend_weight1 = 1
backend_flag1 = 'ALLOW_TO_FAILOVER'

process_management_mode = 'dynamic'
num_init_children = ${NUM_CHILDREN}
min_spare_children = ${MIN_SPARE}
max_spare_children = ${MAX_SPARE}
max_pool = ${MAX_POOL}
serialize_accept = off
child_life_time = 300
child_max_connections = 0
connection_life_time = 120
client_idle_limit = 0
listen_backlog_multiplier = 2

connection_cache = on
memory_cache_enabled = off
memqcache_total_size = 1048576
memqcache_max_num_cache = 64
memqcache_cache_block_size = 16384
memqcache_maxcache = 16384
reset_query_list = 'ABORT; DISCARD ALL'

load_balance_mode = on
statement_level_load_balance = on
disable_load_balance_on_write = 'always'
app_name_redirect_preference_list = 'teduh-writer:primary,teduh-catalog:standby'
delay_threshold = ${DELAY_THRESHOLD}
prefer_lower_delay_standby = on
log_standby_delay = 'if_over_threshold'

enable_pool_hba = off
allow_clear_text_frontend_auth = on

sr_check_period = 2
sr_check_user = 'postgres'
sr_check_password = '${PG_PASSWORD}'
sr_check_database = 'flashsale_db'

health_check_period = 2
health_check_timeout = 2
health_check_user = 'postgres'
health_check_password = '${PG_PASSWORD}'
health_check_database = 'flashsale_db'
health_check_max_retries = 2
health_check_retry_delay = 1
connect_timeout = 2000

failover_on_backend_error = off
failover_command = ''
follow_primary_command = ''
auto_failback = off
detach_false_primary = off

log_destination = 'stderr'
log_line_prefix = '%t: pid %p [${SITE_NAME}/${SHARD_ID}]: '
log_min_messages = warning
pid_file_name = '${RUN_DIR}/pgpool.pid'
EOF

chown -R postgres:postgres "$PGPOOL_DIR" "$RUN_DIR"
chmod 600 "$PGPOOL_DIR/pcp.conf" "$PGPOOL_DIR/pgpool.conf" "$PGPOOL_DIR/pool_passwd"

exec su-exec postgres pgpool -n -f "$PGPOOL_DIR/pgpool.conf" -F "$PGPOOL_DIR/pcp.conf"

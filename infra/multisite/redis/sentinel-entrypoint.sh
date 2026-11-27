#!/bin/sh
set -eu

: "${SENTINEL_QUORUM:=2}"
: "${REDIS_MASTER_NAME:=teduh-sessions}"
: "${REDIS_INITIAL_MASTER_HOST:=redis-session-j}"
: "${REDIS_INITIAL_MASTER_PORT:=6379}"
: "${REDIS_PASSWORD:?REDIS_PASSWORD required}"

# Resolve active Redis IPv4 addresses on xsite-session
resolve_v4() {
  getent ahostsv4 "$1" 2>/dev/null | awk '{print $1; exit}' || true
}

PEER_HOST="redis-session-s"
if [ "$REDIS_INITIAL_MASTER_HOST" = "redis-session-s" ]; then
  PEER_HOST="redis-session-j"
fi

tries=0
MASTER_IP=""
PEER_IP=""
while :; do
  MASTER_IP=$(resolve_v4 "$REDIS_INITIAL_MASTER_HOST")
  PEER_IP=$(resolve_v4 "$PEER_HOST")
  if [ -n "$MASTER_IP" ] || [ -n "$PEER_IP" ]; then
    break
  fi
  tries=$((tries + 1))
  if [ "$tries" -ge 30 ]; then
    echo "Timed out waiting for Redis session host DNS" >&2
    exit 1
  fi
  sleep 1
done

mkdir -p /data/sentinel
CONF=/data/sentinel/sentinel.conf

CUR_MON_IP=""
if [ -f "$CONF" ]; then
  CUR_MON_IP=$(awk '/^sentinel monitor /{print $4; exit}' "$CONF" || true)
fi

NEED_REWRITE=0
if [ ! -f "$CONF" ] || grep -q "sentinel resolve-hostnames yes" "$CONF"; then
  NEED_REWRITE=1
elif [ -n "$CUR_MON_IP" ] && [ "$CUR_MON_IP" != "$MASTER_IP" ] && [ "$CUR_MON_IP" != "$PEER_IP" ]; then
  # Docker network recreation changed container IPs: re-anchor to active master
  NEED_REWRITE=1
fi

if [ "$NEED_REWRITE" -eq 1 ]; then
  TARGET_IP="$MASTER_IP"
  if [ -n "$PEER_IP" ] && redis-cli -h "$PEER_IP" -p "$REDIS_INITIAL_MASTER_PORT" -a "$REDIS_PASSWORD" --no-auth-warning ROLE 2>/dev/null | head -n1 | grep -qx "master"; then
    TARGET_IP="$PEER_IP"
  fi
  cat > "$CONF" <<EOF
port 26379
dir /data/sentinel
sentinel resolve-hostnames no
sentinel announce-hostnames no
sentinel monitor ${REDIS_MASTER_NAME} ${TARGET_IP} ${REDIS_INITIAL_MASTER_PORT} ${SENTINEL_QUORUM}
sentinel auth-pass ${REDIS_MASTER_NAME} ${REDIS_PASSWORD}
sentinel down-after-milliseconds ${REDIS_MASTER_NAME} 3000
sentinel failover-timeout ${REDIS_MASTER_NAME} 10000
sentinel parallel-syncs ${REDIS_MASTER_NAME} 1
EOF
fi

exec redis-sentinel "$CONF"

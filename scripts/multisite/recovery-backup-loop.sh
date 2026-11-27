#!/bin/sh
set -eu

mkdir -p /recovery/backups /recovery/wal /recovery/manifests /recovery/scheduled

stop_requested=0
on_stop() {
  stop_requested=1
}
trap on_stop TERM INT

discover_active_shards() {
  manifest="/runtime/topology-manifest.json"
  [ -f "$manifest" ] || return 0
  awk '
    /"retiredShards"/ { exit }
    /"id":[[:space:]]*"/ {
      line = $0
      sub(/.*"id":[[:space:]]*"/, "", line)
      sub(/".*/, "", line)
      id = line
      state = ""
      psite = ""
    }
    /"state":[[:space:]]*"/ {
      line = $0
      sub(/.*"state":[[:space:]]*"/, "", line)
      sub(/".*/, "", line)
      state = line
    }
    /"primarySite":[[:space:]]*"/ {
      line = $0
      sub(/.*"primarySite":[[:space:]]*"/, "", line)
      sub(/".*/, "", line)
      psite = line
      if (id != "" && state == "active" && psite != "") {
        printf "%s %s\n", id, psite
        id = ""; state = ""; psite = ""
      }
    }
  ' "$manifest"
}

run_tick() {
  interval="${FLASH_BACKUP_INTERVAL:-30}"
  retention="${FLASH_BACKUP_RETENTION:-4}"
  ts=$(date -u +"%Y%m%dT%H%M%SZ")
  sched_id="sched-${ts}"
  cut_dir="/recovery/scheduled/${sched_id}"
  mkdir -p "$cut_dir"

  shards_json=""
  count=0
  verified=0
  failed=0

  for pair in $(discover_active_shards | tr ' ' ':'); do
    [ -n "$pair" ] || continue
    sid=${pair%%:*}
    psite=${pair#*:}
    if [ "$psite" = "jakarta" ]; then
      short="j"
    else
      short="s"
    fi
    host="pg-${sid}-${short}"

    if ! pg_isready -h "$host" -U postgres -d flashsale_db -t 2 >/dev/null 2>&1; then
      failed=$((failed + 1))
      continue
    fi

    dump_path="${cut_dir}/${sid}.dump"
    if PGPASSWORD="$PGPASSWORD" pg_dump -h "$host" -U postgres -d flashsale_db -Fc -f "$dump_path" 2>/dev/null; then
      sha=$(sha256sum "$dump_path" | awk '{print $1}')
      bytes=$(wc -c < "$dump_path" | tr -d ' ')
      toc=$(pg_restore --list "$dump_path" 2>/dev/null | wc -l | tr -d ' ')
      orders=$(PGPASSWORD="$PGPASSWORD" psql -h "$host" -U postgres -d flashsale_db -Atc "SELECT count(*) FROM orders;" 2>/dev/null || echo -1)
      last_wal=$(PGPASSWORD="$PGPASSWORD" psql -h "$host" -U postgres -d flashsale_db -Atc "SELECT COALESCE(last_archived_wal, '') FROM pg_stat_archiver;" 2>/dev/null || echo "")
      count=$((count + 1))
      if [ "$toc" -gt 0 ]; then
        verified=$((verified + 1))
      else
        failed=$((failed + 1))
      fi
      entry=$(printf '{"shard":"%s","primary":"%s","orders":%s,"bytes":%s,"tocEntries":%s,"sha256":"%s","lastArchivedWal":"%s"}' \
        "$sid" "$host" "$orders" "$bytes" "$toc" "$sha" "$last_wal")
      if [ -n "$shards_json" ]; then
        shards_json="${shards_json},${entry}"
      else
        shards_json="${entry}"
      fi
    else
      failed=$((failed + 1))
    fi
  done

  meta_tmp="${cut_dir}/schedule-meta.json.tmp"
  meta_out="${cut_dir}/schedule-meta.json"
  printf '{"scheduleId":"%s","intervalSec":%s,"retention":%s,"timestamp":"%s","activeBackedUp":%s,"verified":%s,"skippedOrFailed":%s,"shards":[%s]}\n' \
    "$sched_id" "$interval" "$retention" "$(date -u +"%Y-%m-%dT%H:%M:%SZ")" "$count" "$verified" "$failed" "$shards_json" > "$meta_tmp"
  mv "$meta_tmp" "$meta_out"
  cp "$meta_out" /recovery/scheduled/latest.json.tmp
  mv /recovery/scheduled/latest.json.tmp /recovery/scheduled/latest.json

  # Prune old scheduled snapshots keeping newest $retention
  old_dirs=$(ls -1dt /recovery/scheduled/sched-* 2>/dev/null | tail -n +$((retention + 1)) || true)
  for old in $old_dirs; do
    rm -rf "$old"
  done
}

# Brief warm-up delay to let fresh primary shards finish starting
sleep_interruptible() {
  secs="$1"
  i=0
  while [ "$i" -lt "$secs" ] && [ "$stop_requested" -eq 0 ]; do
    sleep 1
    i=$((i + 1))
  done
}

sleep_interruptible 5

while [ "$stop_requested" -eq 0 ]; do
  if [ "${FLASH_BACKUP_ENABLED:-yes}" != "no" ]; then
    run_tick || true
  fi
  interval="${FLASH_BACKUP_INTERVAL:-30}"
  sleep_interruptible "$interval"
done
exit 0

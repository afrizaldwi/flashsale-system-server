#!/bin/sh
set -eu
# This is appended only by the fresh PostgreSQL bootstrap process.
printf '\nhost replication postgres samenet scram-sha-256\n' >> "$PGDATA/pg_hba.conf"

# C4 Disaster Recovery and Transaction Integrity

**Status: PARTIAL.** The latest isolated DR-T01 and DR-T02 runs met the measured RTO and snapshot-boundary timing objectives, but the latest dump-restore test still lost acknowledged orders. Timing compliance is not equivalent to complete business recovery.

## Governing targets and measurement definitions

- RTO target: **≤300 seconds**.
- RPO target: **≤60 seconds**.
- T0: the second consecutive HTTP 503 outage probe.
- T1: first successful post-recovery checkout (HTTP 201) after the recovery audit establishes a writable database.
- `rpoBoundaryAgeSeconds`: conservative age of the selected backup/recovery boundary at T0. This is not, by itself, proof that every acknowledged transaction is present.
- Acknowledged-order loss: compare every pre-T0 HTTP 201 receipt in the independent test ledger with the restored database using the idempotency key, order ID, buyer, cart lines, unit prices, total and available delivery-address digest.

A successful RTO and a snapshot boundary younger than 60 seconds do not justify a zero-loss claim when acknowledged orders are absent.

## Latest paired 3-VU drills — 21 November 2026

Both tests used isolated disposable Compose projects, a 60-second checkout workload and an independent acknowledgement ledger. The tests are separate scenarios and must not be merged into one result.

| Metric | DR-T01: standby promotion | DR-T02: dump restore |
|---|---:|---:|
| Maximum VUs / workload | 3 VU / 60 s | 3 VU / 60 s |
| Recovery path | Fence old primary, promote R1 | Force-delete primary, restore verified dump to a new volume |
| RTO | **13.062 s** | **20.799 s** |
| Snapshot/recovery boundary age at T0 | **4.253 s** | **8.129 s** |
| Last verified acknowledged prefix before T0 | 4.253 s | 7.682 s |
| Acknowledged receipts before T0 | 60 | 57 |
| Acknowledged receipts found after recovery | 60 | 21 |
| Acknowledged receipts missing | **0** | **36 (63.2%)** |
| First-to-last missing ACK interval | — | 3.114 s |
| Reconciliation executed | No | No |
| Post-recovery audit | 83 orders / 166 items | 43 orders / 86 items |
| Integrity counters | 0 negative stock, 0 stock mismatch, 0 duplicate key, 0 invalid order | Same: all zero |

DR-T01 recovered all 60 ledger acknowledgements in this run. DR-T02 restored a writable database and returned a new HTTP 201, but only 21 of 57 pre-outage acknowledgements were present. The latest missing acknowledgement interval was 2026-11-21T09:16:03.683Z through 2026-11-21T09:16:06.797Z. The last verified acknowledgement prefix ended at 09:16:03.447Z, 7.682 seconds before T0. The dump boundary age was 8.129 seconds.

The DR-T02 result is a **business-recovery failure** even though its RTO and backup-boundary timing are below their targets. The restore audit found no stock or order invariant violations among the rows that were restored; that does not repair missing acknowledged orders.

Evidence: [DR-T01 incident](../../results/p4/fs-rebuild-scale1m-1121-dr-t01/incident.ndjson) · [DR-T01 ACK comparison](../../results/p4/fs-rebuild-scale1m-1121-dr-t01/pre-replay-gap.json) · [DR-T02 incident](../../results/p4/fs-rebuild-scale1m-1121-dr-t02/incident.ndjson) · [DR-T02 ACK comparison](../../results/p4/fs-rebuild-scale1m-1121-dr-t02/pre-replay-gap.json) · [DR-T02 k6 summary](../../results/p4/fs-rebuild-scale1m-1121-dr-t02/k6-summary.json)

## Separate 12-VU DR-T02 demonstration

A different 90-second run used 12 VUs. It recovered in **19.030 seconds** with a **8.924-second** backup boundary age. The ledger contained 303 acknowledged orders; 128 were found and **175 were missing (57.8%)**. The missing acknowledgement interval was 4.035 seconds, and the last continuously verified prefix preceded T0 by 8.212 seconds. The post-restore audit covered 249 orders and 498 items with zero recorded stock/order invariant violations. This higher-load run remains separate from the 3-VU latest pair.

Evidence: [12-VU incident](../../results/p4/fs-rebuild-20261121-074000-demo-dr-t02/incident.ndjson) · [12-VU pre-replay gap](../../results/p4/fs-rebuild-20261121-074000-demo-dr-t02/pre-replay-gap.json) · [12-VU k6 summary](../../results/p4/fs-rebuild-20261121-074000-demo-dr-t02/k6-summary.json)

## Historical recovery observations — retained, not overwritten

| Run | Scenario | RTO | Boundary age | Acknowledged | Missing |
|---|---|---:|---:|---:|---:|
| 20 Nov `fs-rebuild-261120-7be2` | T01 standby promotion | 12.475 s | 3.898 s | 51 | 0 |
| 20 Nov `fs-rebuild-261120-7be2` | T02 dump restore | 21.543 s | 10.098 s | 76 | 48 |
| 20 Nov `fs-rebuild-review-20261121-042653` | T01 standby promotion | 12.821 s | 3.971 s | 42 | 0 |
| 20 Nov `fs-rebuild-review-20261121-042653` | T02 dump restore | 15.693 s | 6.449 s | 42 | 27 |
| 21 Nov `fs-rebuild-20261121-113530` | T01 standby promotion | 12.564 s | 3.882 s | 42 | 0 |
| 21 Nov `fs-rebuild-20261121-113530` | T02 dump restore | 15.123 s | 6.739 s | 39 | 24 |
| 21 Nov `fs-rebuild-20261121-074000` | T02 dump restore, 12 VU | 19.030 s | 8.924 s | 303 | 175 |
| 21 Nov `fs-rebuild-scale1m-1121` | T01 standby promotion | 13.062 s | 4.253 s | 60 | 0 |
| 21 Nov `fs-rebuild-scale1m-1121` | T02 dump restore | 20.799 s | 8.129 s | 57 | 36 |

Each row describes its own workload, backup contents and ledger. Counts must not be summed or presented as a single test.

## Current backup and recovery boundary

`scripts/backup.sh` runs `pg_dump` in custom format. It publishes a `.dump`, `.sha256` and `.meta.json` triplet after verifying the dump with `pg_restore --list` and calculating SHA-256. The configured default loop interval is 15 seconds. The selected set is validated before restore, and T02 restores to a fresh named volume rather than overwriting the old primary volume.

The current implementation does **not** configure continuous PostgreSQL WAL archiving, a base-backup/WAL chain for PITR, or an off-host immutable backup destination. The host backup directory and the Docker database volumes remain on one physical laptop. A 15-second loop is a target cadence, not a guarantee that every dump completes within 15 seconds or that every acknowledged transaction is recoverable.

## Integrity and reconciliation limitations

- The independent ACK ledger records HTTP 201 acknowledgements, idempotency keys and canonical order details. The delivery address is stored as a digest, not as a full recoverable address snapshot.
- `reconciliation` is recorded as `not-run` in the latest T01/T02 incidents.
- The current dump restore cannot recreate a confirmed order that is absent from the dump.
- An HTTP 202/PENDING response, if introduced by a future asynchronous design, must not be counted as a confirmed order. A commit whose response is lost must be resolved by the original idempotency key.
- Async standby promotion can lose transactions beyond the standby's replayed WAL position; one successful test is not a durability guarantee.

## Required next engineering work

1. Implement and test continuous WAL archiving plus base backup and PITR in isolated Docker volumes.
2. Evaluate synchronous replication and explicitly measure the availability/latency trade-off when the standby is unavailable.
3. Preserve an independent, durable receipt/decision ledger with enough canonical data to reconcile acknowledged orders; do not rely on an address hash alone for reconstruction.
4. Implement idempotent replay/reconciliation with explicit conflict handling and a complete stock/order audit.
5. Test primary loss, standby loss, simultaneous database loss, backend loss and ingress loss separately.
6. Re-run the latest paired DR-T01/T02 workloads and retain both timing and acknowledged-order results.

**Current verdict:** RTO objective demonstrated in isolated tests. Snapshot-boundary age objective demonstrated in those runs. Complete RPO/business recovery is **not accepted** while acknowledged orders remain missing. The one-host environment cannot prove protection against physical laptop or disk loss.

## Engineering cycle c5bea330

The fresh 3-VU T01, T02 and T03 drills recovered with receipt-boundary RPO estimates of 0.111 s, 2.463 s and 1.714 s respectively. RTO was 13.039 s, 25.384 s and 23.844 s. T02 and T03 used a verified physical base and checksummed WAL through a named restore point. The physical boundaries left 25/91 and 18/87 pre-outage receipts missing. Deterministic ledger replay recovered the exact missing orders before reopening traffic. The final audits verified 496/496, 367/367 and 379/379 acknowledged receipts respectively. Redundancy was re-established. Earlier failed attempts remain in their own incident directories. See results/engineering-cycle-20261121-c5bea330/C7.md for timing definitions, gaps, uncertain requests and failure-domain limits.

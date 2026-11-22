# C4 Disaster Recovery and Transaction Integrity

**Status: PARTIAL.** The 12-VU DR-T02 demonstration passed both timing objectives and left 175 acknowledged orders missing after restore. Earlier drill evidence remains below.

## Demonstration drill at 12 checkout VUs

The 90-second checkout-only workload was active when the identified fixture primary was force-removed. PostgreSQL restored the validated custom dump into a fresh named volume, a new two-item checkout returned HTTP 201, and the replacement standby resumed streaming. Two consecutive HTTP 503 probes established T0. RTO was **19.030 seconds** and the conservative snapshot-start age was **8.924 seconds**. Both met the unchanged 300-second and 60-second objectives.

The external ledger recorded 303 successful acknowledgements before the confirmed outage. The independent dump audit verified 128 retained receipts and found **175 missing**, including the earliest at `2026-11-21T00:40:21.757Z` and the latest at `2026-11-21T00:40:25.792Z`. The last receipt in the verified continuous prefix preceded T0 by 8.212 seconds. The missing acknowledgements span 4.035 seconds. In this simulation the customers would already have seen those orders as confirmed, then found them absent after recovery. Reconciliation was not run. The receipt ledger has a delivery-address digest and cannot reconstruct the original address. The earlier 27-of-42 result remains a separate observation.

The recovery audit checked 249 orders and 498 items with zero stock, duplicate or order-invariant violations. Across the entire run k6 recorded 2,993 commits, 160 HTTP 5xx responses and zero transport errors. k6 exited 99 during the induced outage and the drill runner exited 0 after recovery. Teardown reported no remaining fixture containers, volumes or networks. [Live timeline](../../results/p4/fs-rebuild-20261121-074000-demo-dr-t02/incident.ndjson) · [Independent archive audit](../../results/p4/demo-t02-archive-audit.json) · [k6 summary](../../results/p4/fs-rebuild-20261121-074000-demo-dr-t02/k6-summary.json)

## Earlier three-VU drills

| Drill | First RTO / boundary age | Retest RTO / boundary age | First missing / acknowledged | Retest missing / acknowledged |
|---|---:|---:|---:|---:|
| DR-T01 standby promotion | 12.475 s / 3.898 s | 12.821 s / 3.971 s | 0 / 51 | 0 / 42 |
| DR-T02 primary removal and dump restore | 21.543 s / 10.098 s | 15.693 s / 6.449 s | 48 / 76 | 27 / 42 |

The timing targets remain RTO ≤300 seconds and RPO ≤60 seconds. The T02 samples record different workloads and dump contents. Each missing count describes its own run.

The recovery runner now reports a verdict for each timing target and returns a failure status after collecting recovery evidence if a target is exceeded or cannot be verified. Boundary tests cover the exact 300- and 60-second limits and unavailable measurements. Applying the same verdict to the saved timelines returned two timing passes per drill and preserved the recorded acknowledgement counts. [Timing audit](../../results/p4/post-implementation-timing-audit.json)

Final acceptance independently recomputed both elapsed times from the saved incident timelines, checked both consecutive outage probes, the post-recovery HTTP 201, the writer role, streaming replacement standby and all four stock/order integrity counts. The T02 dump was re-read with `pg_restore` and checked against the ledger without changing the backup. Both timing verdicts pass. T02 still has 27 missing acknowledgements and no recorded reconciliation. [Final timeline verdict](../../results/p4/final-acceptance-dr-verdict.json) · [Final independent dump audit](../../results/p4/final-acceptance-t02-archive-audit.json)

| Drill | Injection UTC, 20 Nov 2026 | T0 UTC | T1 UTC | Redundancy UTC |
|---|---|---|---|---|
| T01 | 21:27:19.436 | 21:27:23.235 | 21:27:36.056 | 21:27:39.259 |
| T02 | 21:28:36.560 | 21:28:40.449 | 21:28:56.142 | 21:28:59.707 |

Both drills ran a 60-second k6 workload with three virtual users sending checkout requests. Acknowledgements increased from 24 to 42 immediately before injection. Two consecutive HTTP 503 probes confirmed each outage. T01 fenced the old writer, checked the standby's equal received and replayed WAL positions, promoted the standby, and attached a new streaming replica. T02 forcibly removed the primary container, retained the old volume until teardown and restored the latest validated backup into a different empty volume. Both returned HTTP 201 for a new checkout. Both audits found zero negative stock, conservation mismatches, duplicate keys or invalid orders.

The T02 backup was `backup-20261120T212834Z-1`. The manifest recorded a snapshot start and completion at 21:28:34Z at second resolution. The SHA-256 matched at selection, restore and independent archive audit. The last continuously verified receipt was at 21:28:34.064Z, **6.385 seconds before T0**. The conservative dump-start age was **6.449 seconds**. The 27 missing receipts span 21:28:34.313Z to 21:28:36.441Z, a **2.128-second observed acknowledgement-loss interval**. Fifteen retained receipts matched the enhanced ledger by order ID, items, prices, amount, buyer, payment and delivery digest. T01 verified all 42. No mismatches or unresolved snapshots were found in the receipts present after recovery.

The approved procedure records any reconciliation separately when a replay implementation is available. This run used the dump and the transaction audit. Replay was not run, and all 27 missing receipts remain recorded. An address digest supports verification but cannot recreate an address snapshot for a missing order. The k6 process returned exit 99 during each intentional outage, with 101 and 111 HTTP 5xx respectively and zero transport failures. The recovery runner exited 0 for both and verified zero remaining containers, volumes or networks for each test project.

The archived reconciliation worker rebuilds Redis state from PostgreSQL rows and queries the former single-item order fields and payment statuses. The rebuild stores item quantities and prices in `order_items`. The worker cannot reconstruct a confirmed order absent from the dump. [Archived reconciliation source](../../backend/src/workers/reconcile.js) · [Current database schema](../../database/schema.sql)

Meeting 1's two runbooks and Meeting 4's core acceptance scenarios were both exercised. The saved timings came from isolated drills without autoscaling controllers. The recovery runner and both scaling controllers now share a per-project lock on the workstation. Subprocess tests hold that lock and verify that the actual controllers suspend and a competing recovery exits before Docker actions. A combined live recovery run with active controllers remains unverified. The drills rebuilt standby redundancy. Old-primary failback and F07 full deployment reconstruction remain unverified. Physical host loss is outside the local design's scope. [Host-process lock tests](../../results/p6/post-implementation-unit.tap)

The first invocation failed before Docker startup because Node could not resolve extensionless `.cjs` imports. The imports were fixed and both scenarios were rerun. The persistent manual-testing project was kept separate.

[T01 timeline](../../results/p4/fs-rebuild-review-20261121-042653-dr-t01/incident.ndjson) · [T02 timeline](../../results/p4/fs-rebuild-review-20261121-042653-dr-t02/incident.ndjson) · [T02 pre-replay audit](../../results/p4/fs-rebuild-review-20261121-042653-dr-t02/pre-replay-gap.json) · [Independent archive audit](../../results/p4/post-implementation-t02-archive-audit.json)

[Meeting 1 DR plan](../P1_DRP_Awal_FlashSale_v2.3.docx) · [Meeting 4 DR specification](../P4_Spesifikasi_Arsitektur_FlashSale_v1.2.docx)

# Flash Sale engineering cycle c5bea330

**Overall result: PARTIAL.** The shared session, browser checkout, recovery and static delivery demonstrations succeeded on isolated local fixtures. The historical 1,000-VU acceptance gate was missed. Retain the single-primary checkout control. The results represent one Docker Desktop host.

| Checkpoint | Result | Evidence and decision |
|---|---|---|
| C0 | PARTIAL | Source, documentation, protected resources and backups mapped. Git metadata and a before-image of persistent database rows/objects were unavailable. |
| C1 | PASS | Both backend identities accepted one cookie. The surviving backend retained the buyer after the login backend stopped. Logout, expiry, identity checks and fail-closed Redis behavior passed. |
| C2 | PASS | Three browser viewports completed checkout and replay. PostgreSQL stored the original address, authoritative amount and simulated payment under one unique order key. |
| C3 | PARTIAL | Phase/pool samples, lock waits, k6, host, container, Nginx and replication observations are available. The cause of every transport refusal remains unresolved. |
| C4 | PARTIAL | Inline receipt construction passed correctness and improved short low-load samples. It missed the required heavy-workload error gate. |
| C5 | NOT ADOPTED | Restoring independent owners and decision homes without a common recovery boundary could duplicate finalization or strand inventory. No new partition implementation passed design review. |
| C6 | PARTIAL | 100 VUs passed both initial control trials. At 250 VUs the two error rates straddled 5%. Both 1,000-VU trials failed. |
| C7 | PASS | T01/T02/T03 met local RTO/RPO and final business integrity thresholds after repairs. PITR alone left gaps beyond the named target. |
| C8 | PASS | Both cache nodes served all 28 intended objects with verified hashes, including 10 JS/CSS bundles. Both-edge failure fell back to Express. |
| C9 | PASS, model only | Recalculated low/base/high event and concurrency models. Proposed capacity units and regional behavior have no multi-host measurement. |
| C10 | PARTIAL | Performance/controller acceptance remains open. Historical failed attempts and fresh regression evidence are retained. |

| Practicum | Result | Verified outcome |
|---|---|---|
| P1 | PASS | Session-protected cart, address, simulated payment, immutable receipt and buyer history with browser retry after a lost successful response. |
| P2 | PASS in fixture | Seven Compose configurations validated, active service roles, replica communication, Redis and ingress routing were exercised. |
| P3 | PARTIAL | Post-load stock/order audits passed; high-tier error and automatic contraction gates were missed. |
| P4 | PASS in fixture | Verified physical backup/WAL, promotion, independent receipt audit/replay and replacement standby. |
| P5 | PASS in fixture | Versioned files, dual edge and origin faults, evictions, cache expiry, hash verification and matched direct/cache trials. |

## Checkout and scaling

| Matched 100-VU, 15-second comparison | Commits/s, repeat 1 / 2 | Checkout p95 ms, repeat 1 / 2 | Error %, repeat 1 / 2 |
|---|---:|---:|---:|
| Control | 289.05 / 217.62 | 533 / 1,358 | 0 / 0.08 |
| Inline receipt | 366.63 / 314.38 | 344 / 493 | 0 / 0 |

The candidate was the fastest correct arm in the short comparison. Both SQL paths passed all three checkout tests. In the original authenticated 1,000-VU control runs, the service delivered 180.29 and 180.40 committed orders/s with 93.85% and 93.48% technical errors. The highest repeatedly passing control tier was 100 VUs. Some high-load iterations failed while establishing a session. The audit counted no negative inventory, stock differences, duplicate keys or invalid totals. See C4.md, C6.md and measurements.json for the measurements and workload definitions.

| Write topology | Local disposition | Matched result for this cycle |
|---|---|---|
| Transactional primary with R1 | RETAINED AS BASELINE | Measured at all five tiers |
| Inline receipt CTE | NOT ADOPTED | Short comparison above, full-load trials below |
| Product-owned reservation/decision shards | NOT ADOPTED at design gate | No speed ratio, correctness pass, fault recovery or viable deployment |
| Historical generic Stage C and PostgreSQL queue | REJECTED as defaults | Historic fixtures and evidence preserved separately |

## Recovery, assets and capacity

| Final drill | RTO s | Receipt-boundary RPO at injection s | Missing before replay / acknowledged | Final verified / acknowledged |
|---|---:|---:|---:|---:|
| T01 async standby promotion | 13.039 | 0.111 | 0 / 57 | 496 / 496 |
| T02 force-delete writer under k6, PITR and replay | 25.384 | 2.463 | 25 / 91 | 367 / 367 |
| T03 writer and standby unavailable, PITR and replay | 23.844 | 1.714 | 18 / 87 | 379 / 379 |
| Separate T01 with synchronous remote_apply before and after promotion | 25.872 | 0.099 | 0 / 79 | 359 / 359 |

RTO ends at a successful checked application receipt, after two failed outage probes. The RPO column uses client receipt timestamps and the last contiguous recovered receipt before replay. T02/T03 required the independent ledger to reconstruct exact acknowledged orders beyond the WAL target. Earlier reseed and reconciliation failures are itemized in C7.md. A standby or network outage in synchronous mode withheld an acknowledgement; retry after recovery found the original committed order. Synchronous policy remains experimental.

At 1,000 asset VUs, direct delivery measured 2,048.48 requests/s, p95 665.68 ms and 3.01% errors. CDN delivery measured 3,865.74 requests/s, p95 152.62 ms and 0.99% errors. The two-edge log window contained 139,140 cache hits and 96 successful origin fills/refreshes. The direct fallback returned verified bytes during dual-edge loss. C8.md documents all four paired tiers and the temporary stale HTML reference on the legacy deployment.

The base one-million-total-visitors scenario assumes one hour, 10% peak activity, 0.5 logical requests/s per active visitor and 10% checkout. It yields 50,000 peak logical requests/s and 5,000 new attempts/s. One million simultaneously active users yields 500,000 logical requests/s and 50,000 new checkout attempts/s, rising to 630,000 wire requests/s under the stated retry/poll assumptions. At assumed 65% utilization, the modeled 308 writer partitions, 3,077 worker lanes and 39 queue partitions are sensitivity outputs. Production SKU ownership, recovery across zones, regional capacity and durable admission remain proposals. See C9.md and capacity.json.

## Handoff

The unit invocation reported 18 pass, 0 fail and 2 integration skips. Three live checkout tests passed separately. Browser evidence at 320, 390 and 834 px includes a real successful response loss, exact replay and invoice/history verification. Receipt-specific tests checked rejection of a different buyer's address selector, a forged client total, immutable historical address, isolated history and no duplicate payment. Session failover and post-Redis-loss stock checks appear in session-regression.txt. Reader withdrawal/re-entry and component outages are recorded in reader-final.txt and sync.txt.

Use acceptance-evidence-map.md for coverage and limits, commands/REPRODUCE.md for manual commands, and changed-files.txt for the sanitized local changes. Source work was confined to this workspace. No commit, push, GitHub modification, DOCX edit or persistent migration was performed. The original legacy entry files were restored by hash after detecting a temporary static 404, and all ten legacy CSS/JS requests then returned HTTP 200. Original host backup and DOCX hashes matched. The persistent database and MinIO volumes were not used for injection, upload or reseeding. Their pre-run logical contents cannot be independently reconstructed from this run.

## Fixed and automatic replica trials

Each arm ran for 60 seconds with a 0.2-second think time. Names give the catalog percentage and VUs. The six-backend arm used a fixed replica count. The primary acceptance cohort used zero think time.

| Mode and workload | New commits/s | Technical errors | Checkout p95 ms |
|---|---:|---:|---:|
| fixed-10-100 | 158.46 | 0% | 729.0 |
| fixed-10-500 | 128.44 | 71.98% | 1666.4 |
| auto-10-500 | 138.80 | 65.98% | 1638.1 |
| fixed-10-1000 | 114.62 | 84.38% | 1695.9 |
| auto-10-1000 | 103.03 | 83.49% | 1711.7 |
| fixed-40-500 | 137.69 | 21.78% | 1629.9 |
| auto-40-500 | 108.37 | 27.75% | 1680.6 |
| fixed-40-1000 | 70.97 | 56.92% | 1733.7 |
| auto-40-1000 | 74.02 | 69.20% | 1702.5 |
| fixed-70-1000 | 63.62 | 38.99% | 1805.2 |
| fixed-six-10-1000 | 106.98 | 81.78% | 1798.0 |

Operator scaling 2 to 6 to 2 registered 457 attempts, 456 verified keys and one failed assertion. The writer recorded 456 orders and 912 items with zero invariant violations. CPU scaling reached three replicas from two and failed to return to two within 420 seconds. Raw events are in results/p3/fs-rebuild-c5bea330-acceptance-full/events.ndjson.

## P2 container recreation

The six-container smoke test confirmed both writer and read-only roles, routing through both backend identities, service after one backend stopped, catalog fallback to the writer and reader re-entry. A committed two-line order survived verified primary container recreation on the same fixture volume. All four writer invariant counters were zero. See p2-persistence.txt.

## Matched 1,000-VU checkout comparison

All four 60-second trials used the same image, workload and seed-file hashes, 10% catalog, two-line carts, zero think time and two backends. After warmup, each trial started with 500,000 units per SKU and zero orders. The runtime receipt flag and paired seeds were checked in each container configuration and evidence bundle.

| Receipt path | Seed | New commits/s | Technical errors | Checkout p95 ms | HTTP 201 / database orders |
|---|---:|---:|---:|---:|---:|
| control-1 | 131 | 77.02 | 84.57% | 1772.22 | 4739 / 4739 |
| inline-1 | 131 | 117.29 | 80.47% | 1680.15 | 7219 / 7219 |
| inline-2 | 137 | 114.45 | 81.80% | 1719.48 | 7051 / 7051 |
| control-2 | 137 | 82.50 | 84.35% | 1711.55 | 5079 / 5079 |

Inline receipt construction increased committed throughput in both seed pairs. Technical errors still exceeded 80% in both candidate trials. Neither path passed the 5% gate. Every HTTP 201 matched the database order count, every order had its canonical cart and all four invariant counters were zero. Retain the existing single-primary checkout and leave inline receipts disabled by default. The highest tier passing twice in the baseline ladder was 100 VUs. See matched-comparison.json and commands/matched-1000.ps1.txt in results/engineering-cycle-20261121-c5bea330.

## Final verification

In the authenticated limited-stock regression, 500 distinct buyer attempts produced 50 committed orders and 450 SOLD_OUT responses. Stock ended at zero and the writer had 50 distinct order keys for 50 units. All 1,000 login and checkout checks passed. See limited-stock-final.txt and results/p6/fs-rebuild-c5bea330-limit-final-c1/.

The final Docker comparison found all 18 intake containers, 27 volumes and 17 networks. All eight protected deployment container identities and their volume attachments matched. Zero run containers, volumes or networks remained. Fifteen unused image tags were removed after verifying project ownership. Shared images and builder cache were retained. See final-resource-inventory.txt. The original backup and DOCX hashes matched at final review.

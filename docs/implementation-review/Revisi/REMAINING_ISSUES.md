# Remaining Issues

## Performance and database scaling

- The C3 full-topology matrix remains PARTIAL. The 100-VU 10:90 control passed at 0.00% technical errors; 500- and 1,000-VU checkout-heavy tests exceeded the 5% gate. The fixed six-backend 1,000-VU arm recorded 71.76% technical errors and 28 sampled lock waiters.
- The source of separate TCP connection refusals is not fully localized. The writer-pool acquisition timeouts and HTTP 503 correlation are established for the tested fixed 1,000-VU arm.
- The generic Stage C two-writer/2PC design preserved tested correctness but materially reduced throughput; it remains rejected as default. This does not close the broader question of a different product-owned partition design.
- The optional SQL optimization and PostgreSQL-backed queue were not adopted. The queue's 429 volume and committed throughput do not satisfy the business throughput objective; 202/PENDING is not a confirmed order.
- Hot-SKU row ownership remains a serialization point. Stock escrow or disjoint quota allocation is research-only.

## Disaster recovery

- Latest 3-VU DR-T01: RTO 13.062 s, boundary age 4.253 s, 0/60 acknowledged orders missing.
- Latest 3-VU DR-T02: RTO 20.799 s, boundary age 8.129 s, 36/57 acknowledged orders missing. Separate 12-VU T02: 19.030 s, boundary age 8.924 s, 175/303 missing.
- Reconciliation was not run. The receipt ledger stores a delivery-address digest, not a full address snapshot.
- Backup is periodic custom-format `pg_dump` with SHA-256 and metadata at a configured 15-second cadence. Continuous WAL archiving and PITR are not configured. The host backup directory remains on the same physical laptop.
- Old-primary failback, simultaneous primary/standby loss, complete deployment reconstruction and DR with live scaling controllers remain unverified.

## Sessions and business workflow

- The current default topology has no Redis service in Compose and no active shared login session. A minimal Redis-backed demo session for backend-failure continuity is approved for the next implementation cycle, but is not yet implemented.
- The current buyer selection uses seeded demo identities. Delivery address is read-only/defaulted; payment selection is simulated and there is no separate transfer-detail/payment-confirmation workflow. Any extension must preserve atomic checkout and idempotency.

## CDN and infrastructure boundaries

- The two Nginx edge caches and MinIO origin pass their existing asset tests. The CDN route currently covers `/assets/` only; CSS and JavaScript are served from ingress static paths and remain outside CDN delivery.
- Both-edge loss returns HTTP 502; no automatic origin fallback is implemented.
- One physical Docker host remains a shared failure domain. Local containers and host-mounted backups do not prove protection against laptop, disk or site loss.

[Performance evidence](C3_PERFORMANCE_AUTOSCALING_FINAL.md) · [Disaster recovery evidence](C4_DISASTER_RECOVERY_FINAL.md) · [CDN evidence](C5_REGRESSION_VERIFICATION.md) · [Final acceptance](C6_FINAL_ACCEPTANCE.md)

## Engineering cycle c5bea330

The repeated 1,000-VU 10:90 control failed the internal error gate. Login establishment, pool contention, transport failures and committed throughput require separate accounting. Inline receipts remain disabled. A repeatable single-host workload still cannot establish multi-host partition capacity. A single hot SKU retains one owner.

Continuous archive/restore and synthetic receipt reconciliation were exercised on disposable volumes. The current deployment has not been migrated or reconfigured. The archives remain on the same physical laptop. Host-loss and regional recovery remain unverified. Local demo sessions are ephemeral and require re-login after Redis loss. The academic DOCX files await the user's separate synchronization step.

## R2 findings — 22 November 2026

- A paced mixed profile and a browsing-heavy profile now have two passing 1,000-active-VU trials each. The strict profile passes twice at 250 VUs. The strict 500–1,000 tiers and the paced 1,000-VU hot-cart and 90%-checkout profiles still miss their gates. [Measured results](P3_1000VU_R2_RESULTS.md)
- The 1,000-VU matched placement experiment localized the dial refusals to the Windows-to-published-ingress path. The exact forwarding or accept-queue component remains undetermined. The Linux network run exposed writer-pool saturation separately. [Root cause](P3_1000VU_R2_ROOT_CAUSE.md)
- Two CPU-only scale-in repeats now pass on the fixture. The archived failure shows that intermittent CPU samples above the threshold can postpone scale-in. The production threshold and DR safety guards were retained. [Autoscaling](../../../results/p3/p3-1000vu-r2-20261122-r2-6e6d0be0/R5.md)

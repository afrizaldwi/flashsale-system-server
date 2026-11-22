# TEDUH Flash Sale E-Commerce implementation
Version 2.4 | Updated 21 November 2026 WIB | Local development on Windows and Docker Desktop

The [post-implementation acceptance matrix](implementation-review/C6_FINAL_ACCEPTANCE.md) links to the repeat runs and current status.

## P1 — Business flow

The browser selects a server-seeded demo identity and displays its server-managed delivery address. The browser sends one cart with a UUID v4 key. The primary serializes access to the key, locks products in ascending ID order, and validates the sale window, stock and per-user limits. Checkout writes the order header, line items and stock changes in one SQL round trip within the transaction. Prices and totals come from PostgreSQL. A retry with the original request and key retrieves the committed order after an uncertain response. Order history and the inventory audit use the writer.

## P2 — Containers and routing

Compose file docker-compose.yml defines nginx-ingress, the scalable backend, db-primary and db-standby. Two backend replicas produce the five-container core. Nginx OSS resolves service endpoints using Docker DNS. Nginx routes /api/ to the backend pool and /assets/ to Express. PostgreSQL uses distinct volumes. R1 streams asynchronously after physical base backup. Catalog reads prefer a standby with acceptable WAL lag and expose X-Read-From and X-Replay-Lag-Bytes. GET /api/live and /api/ready show process routing. GET /api/health establishes transactional readiness.

## P3 — Load and scaling

docker-compose.p3.yml adds opt-in readers db-r2 and db-r3. Each backend has up to five writer connections and three per reader. The controllers run outside ingress. The original matrix passed 26 of 32 trials and the post-implementation matrix passed 23 of 32 under the same 5% technical-error threshold. A final isolated test verified the operator-driven 2–6–2 lifecycle and 455 two-item orders with identical-key replay. The 100-VU control passed and higher-load arms exceeded 5%. The 75% automatic policy scaled 2→3→2 under isolated CPU work, but checkout-heavy safeguards made no resize request. A separate Stage A/Stage C matched write-scaling experiment found the tested two-writer/2PC path 81–86% slower than Stage A for 10:90 cross-owner carts; it remains experimental and is not adopted. The optional SQL and PostgreSQL-backed queue experiments also remain unadopted. The one-million-visitor and one-million-simultaneous-user estimates are separate demand models, not tested capacities. See docs/implementation-review/C3_PERFORMANCE_AUTOSCALING_FINAL.md.

## P4 — Recovery

docker-compose.p4.yml declares db-backup, db-restored and db-redundant as opt-in services. FLASH_BACKUP_DIR points to a dedicated host folder. scripts/backup.sh publishes a dump, SHA-256 and a manifest. Restore starts with an empty writer. Fencing and volume ownership verification precede fault injection. T0 is confirmed checkout outage and T1 is a new successful checkout with a clean audit. The latest 3-VU T01 promotion recovered in 13.062 seconds with a 4.253-second boundary age and 0 of 60 acknowledged orders missing. The latest 3-VU T02 dump restore recovered in 20.799 seconds with an 8.129-second boundary age but left 36 of 57 acknowledged orders missing. A separate 12-VU T02 run recovered in 19.030 seconds and left 175 of 303 acknowledgements missing. Timing objectives were met, but complete acknowledged-order recovery was not. No reconciliation ran. The backup loop uses custom-format pg_dump plus SHA-256 and metadata at a configured 15-second cadence; continuous WAL archiving/PITR is not configured. See docs/implementation-review/C4_DISASTER_RECOVERY_FINAL.md.

## P5 — Assets and combined stack

docker-compose.p5.yml routes the same /assets/ URLs through two independent Nginx caches to MinIO. The origin and caches have distinct volumes. Cache TTL is five minutes, inactivity expiry is 30 minutes and capacity is 100 MB per edge. The latest paired benchmark passed seven of eight trials. At 1,000 VUs the dual-edge route delivered 2,111 requests/s at 550.76 ms p95 and 4.41% errors. The direct Express arm recorded 15.29% errors. The active CDN route covers `/assets/` only; CSS and JavaScript still use ingress static paths and are a documented scope gap. Each real edge served verified bytes after warming and the ingress test exercised edge loss and recovery. A separate fixture restored and verified 19 MinIO objects from a SHA-256 manifest. See docs/implementation-review/C5_REGRESSION_VERIFICATION.md.

Apply docker-compose.p3.yml, docker-compose.p4.yml and docker-compose.p5.yml after docker-compose.yml, in that order. Configure FLASH_PG_PASSWORD, FLASH_MINIO_USER, FLASH_MINIO_PASSWORD, FLASH_BACKUP_DIR and FLASH_ASSET_SNAPSHOTS with local values. Only ingress binds to the loopback host port.

## Evidence and boundaries

Overall acceptance remains partial. Both persistent backends were rebuilt from current source, and the refreshed deployment passed browser, catalog, replay and CDN checks with unchanged database fingerprints, volumes and backup checksum. The isolated lifecycle and checkout audit passed and all disposable runtime resources were removed. See docs/implementation-review/C6_FINAL_ACCEPTANCE.md for the current checkpoints and results/checkpoints/FINAL_ACCEPTANCE.md for the original implementation run. The supplied source audit establishes static provenance, and the working-copy design and seed hashes were verified. Migration requires explicit data mapping and a separate review.


## Architecture review addendum — 21 November 2026

- The current single-primary PostgreSQL deployment is retained as the local correctness baseline, not claimed as the final write-scalable architecture for one million simultaneous users.
- A minimal Redis-backed demo session is approved for the next implementation cycle to demonstrate session continuity when a backend fails. It is not implemented in the current Compose topology and must not store authoritative order/inventory state.
- The current demo buyer flow uses seeded identities and a read-only default address; payment is simulated by method selection. Editable delivery address and transfer-detail workflow remain explicit scope gaps pending a decision.
- Nginx is the data-plane reverse proxy/load balancer. The backend scaling controller is a separate control-plane process that changes replica counts; it is not a second request router or a component inside Nginx.
- Current CDN routing sends `/assets/` through two Nginx edges to MinIO. CSS and JavaScript remain outside the CDN path.
- See `P1_Spesifikasi_Arsitektur_FlashSale_v2.4.docx`, `diagrams/FlashSale_Arsitektur_P1-P5_v2.4_Editable.drawio`, and the revised C3/C4/C6 acceptance records.

## Engineering cycle c5bea330

The fresh fixture runs six core containers: two Express replicas, Nginx, PostgreSQL primary/R1 and dedicated ephemeral Redis. Protected checkout and history use opaque server-side sessions. The unchanged persistent deployment continues to use its original bind-mounted entry files. Newly created ingress containers serve frontend/release entry files on the ordinary storefront URL. Run scripts/version-frontend.cjs after changing bundle sources. PostgreSQL owns delivery-address snapshots, payment simulation and inventory. Existing installations require the additive orders.payment_simulation migration before starting the revised server. Deployment to the persistent project was outside this cycle.

The direct/CDN fixture verified all 28 assets, including 10 JS/CSS bundles. Both edges down reached Express directly with the expected bytes. See results/engineering-cycle-20261121-c5bea330/C1.md, C2.md and C8.md for the runtime boundaries.

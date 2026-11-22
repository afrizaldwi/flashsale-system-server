# Architecture Review Addendum v2.4 — 21 November 2026

This addendum preserves P1 v2.3 as the original design baseline and records the current implementation, lecturer feedback and next-cycle decisions. It does not claim that proposed components are already implemented.

## Current local topology

- Nginx ingress is the HTTP data plane and uses Round Robin for the backend upstream.
- Express backends are stateless API instances; current default count is two, with the P3 controller able to scale from two to six.
- The scaling controller is a separate control-plane process. It monitors backend/container and host headroom plus PostgreSQL safeguards, then changes replica count. It is not a second load balancer.
- One PostgreSQL primary remains the sole write authority. R1 is an asynchronous standby; R2/R3 are optional read replicas.
- P5 serves `/assets/` through two Nginx edge caches backed by MinIO. CSS and JavaScript still use ingress static root paths.
- P4 backup uses `pg_dump` custom format, SHA-256 and metadata, with a configured 15-second loop. No continuous WAL archive/PITR is configured.

See [current P3 diagram](diagrams/P3_Arsitektur_Aktual.png), [P4 recovery diagram](diagrams/P4_Arsitektur_Pemulihan.png), and the editable [Draw.io addendum](diagrams/FlashSale_Arsitektur_P1-P5_v2.4_Editable.drawio).

## Database decision

The single-primary deployment is retained as the local baseline, not accepted as the final write architecture for one million simultaneous users. The generic Stage C two-writer/coordinator/2PC implementation passed its isolated correctness/fault suite but reduced 10:90 cross-shard checkout throughput by 81–86% versus Stage A. It is not adopted.

A new product-owned partition experiment remains open: each database shard would be the sole writer for disjoint SKU ownership. Cross-shard multi-item checkout requires durable reservation/decision/compensation, idempotency, fencing and reconciliation. This is a candidate design, not an implementation decision.

## Session continuity

A minimal Redis-backed demo session is approved for the next implementation cycle. The same HTTP-only session cookie must be recognized by Backend 2 after Backend 1 is stopped. Redis is session storage only; PostgreSQL remains authoritative for order and inventory. The active Compose topology does not yet implement this feature.

## Business-flow gaps

Current flow uses seeded demo identities, a read-only default delivery address and simulated payment-method selection. Address editing/selection and transfer-detail/payment-confirmation steps are not implemented. These remain explicit scope gaps to resolve without weakening atomic checkout or idempotency.

## Latest DR evidence

| Run | RTO | Boundary age | Acknowledged orders missing |
|---|---:|---:|---:|
| Latest DR-T01, 3 VU | 13.062 s | 4.253 s | 0/60 |
| Latest DR-T02, 3 VU | 20.799 s | 8.129 s | 36/57 |
| Separate DR-T02, 12 VU | 19.030 s | 8.924 s | 175/303 |

RTO and backup-boundary timing met targets, but T02 acknowledged-order loss remains unreconciled. A boundary age under 60 seconds is not proof of complete acknowledged-order recovery.

## CDN scope

Current `/assets/` paths pass through the two edges. Stylesheets and JavaScript are served from ingress static paths and are not yet cached by the CDN. The next P5 revision must verify versioned CSS/JS bytes and cache behavior before claiming full static-asset delivery.

## One-million-user scope

One million total visitors and one million simultaneous active users are separate capacity objectives. The current model estimates 50,000 logical RPS for the base one-million-visitor event peak, and 500,000 logical RPS (about 630,000 with retries/polling) for the base one-million-simultaneous-user case. These are modeled demands. Per-shard, worker and queue capacities are unmeasured inputs; the laptop did not test one million users.

## Verified fixture changes in c5bea330

See docs/diagrams/revisi/current-topology.drawio and cdn-flow.drawio. Shared Redis sessions survived a backend failure through ingress. Both edges served every manifest entry by digest. The release adds a private Express fallback for loss of both edges. The prior sections describe the earlier deployment. Promotion/recovery and synthetic receipt reconciliation are recorded separately in this cycle's C7 evidence. Multi-host partitioning remains proposed.

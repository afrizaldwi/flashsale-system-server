# R4 adoption decision

**Retain the single-primary P1–P5 deployment.** Buyer-affinity checkout with escrowed inventory remains an isolated experiment. The default Compose topology, guarded backend autoscaler, reader routing, recovery path and CDN configuration keep their existing behavior.

| Gate | Evidence and disposition |
| --- | --- |
| Correctness | Passed locally. A cart committed atomically on its buyer owner, and stock, quota, idempotency, routing and transfer audits reconciled. The 500-attempt stock race produced exactly 50 successes and 450 SOLD_OUT responses. [Correctness evidence](R24.md) |
| Recovery | Demonstrated for A and B independently in fresh volumes using verified base and WAL. The registry rejected the other writer's recovery witness, fenced old generations and replayed a pending transfer once. Registry loss and simultaneous writer loss remain untested. [Recovery evidence](R27.md) |
| Matched performance | Adoption failed. Both architectures met all gates in 14 of 30 measured arms. Both repeated the gates at 500 VUs for Profile A and standard-cart C. Each 1,000-VU profile had at least one failing seed per architecture. [Matched performance](R4_PERFORMANCE_COMPARISON.md) |
| Scaling | A third writer joined and retired safely in the fixture. The CPU-only controller grew and shrank the app tier. Three app replicas confirmed fewer orders under the fixed-writer hot-cart test in both seeds. [Scaling evidence](R26.md) |
| Retained deployment | P1, P2, all three P4 drills and P5 passed the retained-topology regressions. Protected inventory and file fingerprints matched after teardown. [Regressions and custody](R27.md) |

Under uniform hot carts at 1,000 VUs, escrow confirmed 59.67–65.98 orders/s versus 45.70–59.85 for the control. Escrow also recorded 28.12–33.63% technical errors, checkout p95 above 2.1 seconds and confirmation below 46% in both seeds. With skewed buyers, writer A received 80% of assignments and committed 56.77–57.42% of observed orders at 1,000 VUs, while recording the larger sampled checkout queues. The observed gains under saturation do not establish a higher reliable write capacity. [R25 gates and diagnostics](R25.md)

The capacity model sizes four scenarios from qualifying local measurements and explicit workload assumptions. Its equivalent lane counts depend on utilization, skew and failover assumptions. The shared registry's saturation capacity and cross-host recovery still need measurement for any future deployment decision. [Capacity model](R4_ONE_MILLION_CAPACITY_MODEL.md)

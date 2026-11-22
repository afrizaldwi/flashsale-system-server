# Local capacity analysis

| Bottleneck | Signal to inspect | Mitigation to evaluate |
|---|---|---|
| Single ingress | ingress CPU, upstream failures, p95 | Keepalive and topology limits |
| Express CPU | per-container utilization and backend ID count | Scale when DB/host headroom permits |
| Catalog reads | endpoint p95 and replica activity | Eligible standby fan-out |
| Writer | commits/s and write p99 | Bounded pools, short SQL transaction |
| Hot SKU locks | pg_stat_activity lock waiters | Stable lock order, admission and retry pacing |
| Connection limits | active/waiting connections | Five writer connections per backend |
| WAL lag/fanout | pg_stat_replication replay LSN and lag bytes | Cap replicas and exclude lagging readers |
| Oversell | stock conservation and final-unit race | Lock product rows and validate all cart items |
| Retry storms | errors and duplicate key rate | Stable client keys and bounded retries |
| Shared Docker host | CPU, memory and generator limits | Bound test duration and separate generator in subsequent experiments |

Analytical demand: 1,667 visits/s, 3,333 catalog GET/s and 167 checkout attempts/s averaged over ten minutes. The checkout burst case is 1,667 POST/s. One thousand k6 virtual users are a concurrency input. The requests/s and achieved endpoint mix come from the k6 results.

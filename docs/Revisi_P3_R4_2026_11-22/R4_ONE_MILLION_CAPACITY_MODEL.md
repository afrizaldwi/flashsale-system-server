# R4 one-million-user capacity model

These are event and infrastructure planning calculations. All measured rates came from the local fixtures. None of the four scenarios ran as a load test. The model preserves the existing project assumptions where applicable and records the scenario overrides, background arrivals and formulas in its machine-readable output.

## Event and peak assumptions

| Scenario | Duration | Peak active | Peak active share | Arrival rate at peak | Session | Requests per active user/s | Catalog share | Conversion | Retry | Cart lines | Hot SKU | Shard skew | Cache hit | Staleness |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| million visitors in one hour | 3600 s | 100,000 | 10.0% | 833.3 | 120 s | 0.5 | 90.0% | 5.0% | 10.0% | 2 | 25.0% | 1.2 | 97.0% | 2 s |
| million simultaneously active | 1200 s | 1,000,000 | 100.0% | 8,333.3 | 120 s | 0.5 | 90.0% | 5.0% | 10.0% | 2 | 25.0% | 1.2 | 97.0% | 2 s |
| flash-sale opening burst | 1800 s | 200,000 | 20.0% | 2,222.2 | 90 s | 0.35 | 40.0% | 12.0% | 8.0% | 2 | 60.0% | 1.6 | 97.0% | 2 s |
| checkout-heavy stress | 1800 s | 400,000 | 40.0% | 2,222.2 | 180 s | 1 | 10.0% | 15.0% | 25.0% | 4 | 75.0% | 1.8 | 90.0% | 1 s |

The visitor scenarios place a peak plateau inside the event and spread remaining arrivals over the rest of the window. The simultaneous-user scenario holds one million active users at a constant plateau, replacing sessions as they expire. Its total session starts may exceed one million. Cache hit and maximum staleness apply to catalog reads. Checkout consults authoritative stock and receipt state.

## Demand and equivalent capacity

| Scenario | API RPS | Catalog origin RPS | Checkout attempts/s incl. retry | Confirmed orders/s | Receipt lookups/s | Control-equivalent lanes | Escrow lanes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| million visitors in one hour | 51,433 | 1,350 | 5,500 | 42 | 100 | 138 | 277 |
| million simultaneously active | 514,333 | 13,500 | 55,000 | 417 | 1,000 | 1,375 | 2,761 |
| flash-sale opening burst | 78,102 | 840 | 45,360 | 267 | 2,520 | 1,512 | 3,036 |
| checkout-heavy stress | 549,822 | 4,000 | 450,000 | 333 | 57,600 | 16,871 | 33,876 |

The retained control calibration uses 92.33 confirmed orders/s. R25 C-standard at 500 VUs, slowest tested writer across all qualifying repetitions.
The escrow calibration uses 45.98 confirmed orders/s. R25 C-standard at 500 VUs, slowest tested writer across all qualifying repetitions.

Each lane is budgeted using the observed unit rate times 65.0% target utilization and 80.0% retained capacity after failure, divided by the scenario’s shard skew. The estimate budgets every checkout attempt and retry at the cost of a successful checkout. A set of equivalent single-primary lanes still needs an ownership design to process one event. The buyer-affinity registry has no independent saturation measurement and can cap aggregate throughput below these estimates. Sensitivities at assumed rates of 50, 100, 150 and 250 orders/s are in the model output.

## Retention, network and failover

| Scenario | Retained replicated payload GB | Backup payload floor GB | Commit WAL GB | Peak primary WAL MB/s | Peak replica WAL MB/s | Peak API response GB/s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| million visitors in one hour | 258.59 | 86.20 | 0.08 | 0.07 | 0.13 | 0.21 |
| million simultaneously active | 2,585.86 | 861.95 | 0.78 | 0.65 | 1.31 | 2.11 |
| flash-sale opening burst | 814.14 | 271.38 | 0.19 | 0.42 | 0.84 | 0.32 |
| checkout-heavy stress | 6,970.52 | 2,323.51 | 0.24 | 0.52 | 1.05 | 2.25 |

Payload projections use the project’s existing command, line and response sizes. They reserve space for a command record per logical attempt and committed order lines. The retained synchronous checkout persists the confirmed cart. The model accounts for three copies and seven retained events, with a separate backup payload floor. WAL quantities use the measured control sample and approximate first-to-last counters. Physical backup size, indexes, archival copies, replication catch-up bandwidth and retained device capacity require infrastructure-specific sizing. The headroom assumes that 80% of lane capacity survives a failure. The local fixtures do not prove this availability across physical failure domains.

[Measured calibration and WAL samples](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/diagnostics/R28-model-inputs.json) · [Detailed scenario outputs](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/diagnostics/R28-one-million-model.json) · [Model calculations](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/commands/capacity-r4.cjs)

# Stage A versus Stage C workload comparison

The single-writer reference and the experiment used the same Windows Docker Desktop VM, loopback ingress, two fixed Express backends, k6 script, 60-second holds and 200 ms think time. The generator used the same request mix and synthetic buyers. The cross profile used two different-owner items, the balanced profile one uniformly assigned item, and the hot profile one product. The high-stock cases began with 500,000 units per SKU. The limited hot case began with 50 on the hot SKU. Each successive trial reset disposable data after auditing the preceding workload.

The unoptimized and frozen Stage A references use the same business path, so S0 and S1 same-configuration runs quantify variation. Earlier C3 results are historical and unpaired. S2 uses two inventory owners and an order coordinator. Stage A includes R1 and uses its catalog reader path. Stage C reads catalog state directly from the owners. All database containers have 512 MiB limits and share the same VM CPU budget. Stage C has 1.5 GiB of database memory limits versus 1 GiB in Stage A. The measured comparison includes the cost of the two architectures' read paths and different numbers of database containers.

| Matched 10:90 cross-shard cart | Stage A orders/s | Stage A repeat orders/s | Stage C orders/s | A errors | A repeat errors | C errors | C throughput change vs A |
|---|---:|---:|---:|---:|---:|---:|---:|
| 100 VUs | 273.23 | 277.47 | 50.19 | 0.16% | 0.00% | 14.78% | −81.6% |
| 500 VUs | 264.73 | 238.84 | 49.30 | 15.49% | 17.22% | 74.61% | −81.4% |
| 1,000 VUs | 267.39 | 202.77 | 37.60 | 47.52% | 57.57% | 84.17% | −85.9% |

| Other matched cases at 100 VUs | Stage A orders/s | Stage C orders/s | A errors | C errors | C throughput change vs A |
|---|---:|---:|---:|---:|---:|
| Balanced single-item 40:60 | 255.91 | 94.36 | 0.00% | 2.87% | −63.1% |
| Hot SKU 10:90 | 164.72 | 43.23 | 0.00% | 17.44% | −73.8% |
| Limited hot SKU 10:90 | 0.83 | 0.81 | 0.00% | 1.34% | −2.3% |
| Browsing 90:10 cross cart | 47.99 | 32.92 | 0.00% | 1.16% | −31.4% |
| Mixed 70:30 cross cart | 127.66 | 64.00 | 0.10% | 0.16% | −49.9% |

Both limited tests fulfilled exactly 50 orders. Stage A reported 24,967 business rejections and S2 reported 4,247. A different number of requests finished under the closed-loop load. The quota and inventory audits passed in both cases. Four Stage C trials passed the 5% error gate. All three heavy cross-cart trials and the high-stock hot-SKU trial failed it. No HTTP 429 was recorded in the eight pairs.

At 100 VUs, Stage C checkout p95 rose from 458.82 ms to 1,912.67 ms. For successful Stage C checkouts, claim establishment p95 was 1,496 ms and fence acquisition p95 was 582 ms. The claim phase covers decision connection acquisition, identity, the per-key lock, routing and inserting the claim. The global decision write itself had a 4.7 ms p95. Docker sampled one coordinator lock waiter at most, 20 coordinator client connections, and up to four prepared order branches on the coordinator. Peak coordinator CPU was 95.1% of a logical core and VM CPU peaked at 30.5%. The evidence points to queueing in the coordinator path and serialization at the durable product fences, with additional prepare and finalize work. It does not isolate each individual cause inside the claim phase. Catalog p95 fell in the Stage C run while the closed-loop generator completed fewer total requests.

CPU-normalized rates divide successful orders/s by the sum of the mean sampled CPU fractions on the trial's database containers. The memory-normalized rate uses the declared aggregate database memory limit, not observed consumption. Disk I/O deltas use the first and last Docker sample within the trial and omit unsampled portions. The two deployment shapes share one physical host. The normalized metrics describe this experiment and cannot predict a multi-host speedup.

| Comparison at 100 VUs | A orders/s per sampled DB core | C orders/s per sampled DB core | A orders/s per GiB of DB limit | C orders/s per GiB of DB limit |
|---|---:|---:|---:|---:|
| Cross-shard 10:90 | 135.98 | 36.92 | 273.23 | 33.46 |
| Balanced single-item 40:60 | 139.16 | 44.04 | 255.91 | 62.90 |
| Hot SKU 10:90 | 145.96 | 59.84 | 164.72 | 28.82 |

The one-million-visit model is about 1,667 arrivals per second over ten minutes. At a 10% checkout conversion, it needs about 167 attempt/s on average. If 100,000 attempts arrive in a minute, the burst is about 1,667 attempts/s. The Stage C cross-cart run committed only about 38–50 orders/s and exceeded the 5% threshold at all three loads. Orders/s at these VU settings measures completion from a closed-loop generator and cannot certify a particular open arrival rate. [P3 demand assumptions](../../FLASHSALE_IMPLEMENTATION_CHECKPOINTS.md#1m-demand-analysis-illustrative-assumptions-only)

[Stage A raw analysis](../../../results/p3-write-scaling/fs-write-20261121-110421-initial-a/analysis.json) · [Stage A repeat analysis](../../../results/p3-write-scaling/fs-write-20261121-111349-repeat-a/analysis.json) · [Stage C raw analysis](../../../results/p3-write-scaling/fs-write-20261121-112354-faults-c/analysis.json) · [Matched comparison JSON](../../../results/p3-write-scaling/fs-write-20261121-112354-faults-c/comparisons.json) · [Throughput chart](../../../results/p3-write-scaling/fs-write-20261121-112354-faults-c/write-throughput.png) · [Technical errors chart](../../../results/p3-write-scaling/fs-write-20261121-112354-faults-c/write-errors.png)

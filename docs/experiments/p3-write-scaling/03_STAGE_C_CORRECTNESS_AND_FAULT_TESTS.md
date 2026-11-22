# Stage C correctness and interruptions

The fixture used three distinct PostgreSQL system identifiers and independent named volumes. Writer A owned IDs 2, 4, 6 and 8. Writer B owned IDs 1, 3, 5 and 7. All three had writable roles and a prepared-transaction limit of 24. The database rejected an attempted wrong-owner row. Each checkout used a synthetic buyer and one UUID key. [Stage C fixture and raw case events](../../../results/p3-write-scaling/fs-write-20261121-112354-faults-c/events.ndjson)

| Case | Runtime evidence |
|---|---|
| SC-01 | One successful cart on each owner with correct price, one decremented SKU, and verified independent write ownership. |
| SC-02 | Same-owner two-item cart returned 201, then 200 with an identical receipt when item order was reversed. The durable participant list contained A and the order authority. |
| SC-03 | Cross-owner cart returned a two-item combined receipt for 11,498,000.00. Both stock deductions and all three commit markers were verified. |
| SC-04 | The second shard rejected an out-of-stock item. The other shard's previously staged deduction rolled back. No order or branch marker committed. |
| SC-05 | Concurrent equivalent keys returned one 201 and one 200 with the same receipt. |
| SC-06 | Same key with a changed cart returned `409 IDEMPOTENCY_CONFLICT`. Stock stayed the same. |
| SC-07 | One of three concurrent last-unit attempts succeeded. Two returned `SOLD_OUT`, and stock reached zero. |
| SC-08 | One of four concurrent checkouts succeeded across both owners under a per-product limit of one. Three returned `USER_LIMIT`. |
| SC-09 | Abrupt process exit before PREPARE left zero prepared branches. Replay observed durable ABORT and returned 409. |
| SC-10 | One prepared shard was captured before replay. Durable ABORT rolled it back and replay returned 409. |
| SC-11 | Three prepared branches were captured before replay. Durable ABORT rolled all of them back and replay returned 409. |
| SC-12 | Durable COMMIT was present with one committed inventory shard and two prepared branches. Lookup returned 404 and an overlapping checkout received 503 with `Retry-After: 2`. Replay finished both remaining branches and returned 200. |
| SC-13 | All three branch markers and the completed claim existed before the response. Replay returned 200 with one committed cart. |
| SC-14 | Writer B stopped while PostgreSQL showed the in-flight cross-owner checkout waiting on its product lock. The request returned HTTP 503 and had no visible receipt. After restart, replay returned 409 with durable ABORT, zero prep/commit markers and unchanged stock. This focused run extended the original case that submitted checkout after B had stopped. [In-flight outage evidence](../../../results/p3-write-scaling/fs-write-20261121-114203-active-outage-c/events.ndjson) |
| SC-15 | Actual coordinator stop caused HTTP 503. After stable coordinator and worker restart, the elected worker completed the recorded COMMIT before a client replay. The replay returned 200. |
| SC-16 | All eight workload-ending audits found zero pending claims, SKU fences, prepared transactions, negative stock, duplicate keys, invalid orders, participant mismatches and quota mismatches. The disposable dataset was reset between workloads. Across the eight audits, 22,977 orders and 37,373 line items were checked. The final audit checked 3,898 orders and 7,796 items. |
| SC-17 | Catalog returned eight products from the shard owners. After the faults, receipt lookup and history returned the same committed order. The audit had zero violations, pending claims or prepared transactions. |
| SC-18 | Baseline-mode P1–P5 checks completed, with the previously documented DR-T02 acknowledged-order loss still present. [Regression results and adoption decision](06_ADOPTION_DECISION_AND_REMAINING_ISSUES.md) |

SC-09 through SC-13 each captured an actual backend process exit with code 77 and a client HTTP 502. The same event row records the exact transaction key, configured fault point, container ID, durable decision, three prepared/committed branch states before and after replay, and final HTTP status. An initial run reached SC-09 but its self-issued SIGKILL left the container's PID 1 running. That run failed the interruption assertion and was torn down. The corrected hook exits directly before further app work or graceful cleanup. [Initial failed fixture](../../../results/p3-write-scaling/fs-write-20261121-112228-integration-c/events.ndjson)

The read-only recovery monitor captured one worker-completed COMMIT during the fault sequence and 19 deferred recovery attempts during the workload sequence. The raw entries report `Error` for those attempts and do not identify a more specific SQL or pool condition. No attempt remained unresolved in the quiescent audits. [Recovery observations](../../../results/p3-write-scaling/fs-write-20261121-112354-faults-c/recovery-monitor.ndjson)

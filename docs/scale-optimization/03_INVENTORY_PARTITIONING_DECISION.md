# Inventory ownership decision

Retain the single writer. Each multi-item checkout locks product rows by ascending ID, checks sale window, stock and quota under those locks, snapshots server prices, writes all items and decrements stock in one transaction. The waiting room does not reserve stock. A queued buyer can ultimately receive SOLD_OUT.

Historical hot-SKU results were 164.72 orders/s for Stage A and 43.23 for Stage C at 100 VUs. Both limited-stock runs sold exactly 50 units. Stage C lost throughput in all eight pairs. Its distributed coordinator and two-phase commit remain experimental. Report 04 includes a new hot workload; a slower hot run alone cannot isolate lock contention from the queue, pool or generator. The criterion for an escrow experiment is sustained, dominant hot-row wait after admission combined with material throughput loss against the same single-item cart distributed across SKUs. Without that attribution, stock escrow adds recovery obligations without an established benefit.

The scale-out ownership proposal assigns each SKU a fenced owner. Introducing multiple allocations for one SKU would require a durable transfer ledger: debit donor rights, record a unique transfer, then credit receiver rights once. Outstanding reservations count against rights until committed or released once. A crash must retain a traceable in-flight transfer. This mechanism has no local benchmark or recovery proof.


At 1,000 VUs, the optimized synchronous single-item hot trial fell from 480.39 orders/s on uniformly distributed SKUs to 149.11 on one SKU. With queue admission, those rates were 11.33 and 10.60. In the latter pair both carts were single-item and both tests were dominated by overload on the admission path. This is evidence of hot-row contention in the synchronous path and insufficient evidence that stock escrow will fix the queued path. No stock bucket or additional writer was deployed.

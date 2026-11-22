# Regression and recovery evidence

The baseline and candidate use separate Compose project labels, storage and credentials. The queue and order ledger share a PostgreSQL backup and transaction boundary. A PENDING reply can precede permanent loss of the underlying storage: ordinary local commits survive a worker or database restart, while an older backup can omit acknowledged commands. The historical P4 DR-T02 drills lost 175 of 303 and 27 of 42 previously acknowledged orders. The 175-missing run recovered in 19.030 seconds from an 8.924-second-old snapshot. Those results remain part of the project record.

| Correctness gate | Evidence or boundary |
|---|---|
|Nonnegative stock, conservation, no duplicate order|Each completed benchmark drains and runs the independent database audit. Queue runs also count all stored CONFIRMED commands against the order table.|
|Multi-item atomicity and sold out|The optimized writer fixture raced three buyers for one remaining unit in a two-line cart. One committed and two received SOLD_OUT. Invalid user/cart, closed sale and quota checks run on the business path.|
|Stable replay|Reordered equivalent inputs replay the same order; conflicting reuse returns 409. The queue fault suite compares duplicate submissions and checks the order count after a lost commit response.|
|Pending presentation and admission|The API returns WAITING or PENDING without an order. UI polling and manual retry can display the invoice only after a terminal confirmed receipt.|
|Lost worker before commit|The fault harness terminates the actual PostgreSQL worker session after writes while its transaction is open. The order disappears and the durable command remains pending.|
|Lost worker after commit|The harness terminates the session after PostgreSQL accepted COMMIT. The subsequent original-key request reads one saved order. There is no separate acknowledgement transaction.|
|Full queue, expiration, retry, DLQ|Small limits force WAITING and 429. A ticket expires before inventory acquisition. A transient trigger error retries, reaches DEAD at the configured retry limit and is successfully redriven after repair.|
|Reservations and compensation|The local queue acquires no stock reservations. Cart transaction rollback releases locks and reverses all writes. Expiring a waiting ticket cannot release or duplicate stock. Distributed compensation remains unverified.|
|Broker restart and database outage|The database is the broker. New submissions during outage receive 503. The original volume retains pending commands after restart.|
|Restore boundary|The fixture takes a custom-format dump with a pending command, restores into a fresh database and counts durable states. The final drill additionally compares a pre-snapshot accepted key and a later acceptance against that restore.|
|Resource scope|Each runner verifies Compose labels, exact fixture volumes and attachments before cleanup. Event logs record remaining container, network and volume counts.|

These tests inject a worker database-session death, including ambiguous commit acknowledgement. An abrupt loss of the entire Docker host, corrupted medium, simultaneous zone failure, an indefinitely failed network and cross-region recovery have no local proof. The admission secret must be recovered independently for existing ticket signatures to remain valid. A restored command whose original acceptance is missing requires reconciliation from an independent receipt ledger. Neither the ticket HMAC nor a database backup alone provides that ledger.


## Executed regression suites

| Area | Actual result |
|---|---|
| Unit suites | 18 passed, zero failed, two fixture-dependent tests skipped offline. Running the checkout suite on the live optimized fixture gave three passed, zero failed or skipped. |
| P1 browser | Chromium checkout, receipt recovery, cart, mobile and monitor passed once on the synchronous fixture and once on the queue fixture. A dropped HTTP 202 was recovered with the same key. |
| P1 asynchronous contention | Three simultaneous two-line carts contended for one remaining unit. One CONFIRMED and two SOLD_OUT; the other SKU decreased by exactly one. |
| P2/P3 replica eligibility | Paused replay reached 3,973,528 bytes of lag. The catalog withdrew the replica, a checkout committed only on the writer, and the reader rejoined at zero lag. During writer outage the degraded replica served eight products while checkout returned 503. |
| P3 load and scaling | The 100–1,000 VU matrix exercised two fixed backends. Current policy and topology-lock tests passed. The previously demonstrated CPU-triggered 2→3→2 autoscale lifecycle is historical evidence. |
| Queue recovery | Before-commit connection death retained the command; after-commit disconnect replayed one receipt. Bounded retry, expiry, poison-age dead-letter and manual redrive passed. Original synchronous order replay matched exactly and conflicting reuse was rejected. |
| P4 snapshot and promotion | Restored two CONFIRMED, one PENDING, one EXPIRED and one DEAD. Processing the restored command produced three orders and six items with zero violations. A later HTTP 202 was absent from the snapshot. After fencing the old writer, the promoted standby resumed the final pending command and held four orders. |
| P5 | Fresh fixture verified object upload and restoration, cache behavior on both edges, versioned objects, TTL expiry, origin outage and cache capacity. The evidence recorded both edges and teardown. |

The first extended restore run stopped at the expected-202 assertion. Its deliberately paused worker had left a command older than the five-second admission target, so the next submission correctly received 200 WAITING. The corrected drill drains the recovered command before submitting the post-snapshot sentinel, then asserts both 202 and PENDING. The failed transcript is retained as final-check.txt and the successful repetitions as recovery-retest.txt and legacy-proof.txt under results/scale-optimization.

The first scaled-arrival cache runs returned catalog failures because the handler read a missing request variable. The fix uses the Express request argument, and the regression probe now requires HTTP 200, eight products and a live HIT through ingress. The repeated optimized and queued arrival runs both recorded zero technical errors. Their initial failures and corrected results appear separately in report 04.

The original P4 incident runners also executed against fresh single-primary fixtures during this goal. DR-T01 promoted the standby in 13.062 s with a 4.253 s recovery-boundary age and verified 60/60 prior acknowledgements. DR-T02 restored the dump in 20.799 s with an 8.129 s boundary age; 21 of 57 prior acknowledgements survived and 36 were missing. Both met the existing timing objectives. Both business audits reported zero stock, duplicate and order violations. Neither drill replayed missing acknowledgements. Full timelines, per-key gaps and synthetic backups are in results/p4/fs-rebuild-scale1m-1121-dr-t01 and results/p4/fs-rebuild-scale1m-1121-dr-t02.

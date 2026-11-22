# Stage C product-owned write sharding design

This addendum describes the isolated experiment. The Stage A reference retains the single-writer transaction and existing pool and timeout settings. The production Compose files remain the reference for P1–P5.

## Ownership and visibility

```mermaid
flowchart TD
  Client[Browser or k6] --> Ingress[Nginx ingress]
  Ingress --> App[Two Express backends]
  App --> Orders[Coordinator PostgreSQL<br/>Idempotency, decisions, orders, line items]
  App --> A[Writer A PostgreSQL<br/>Even product inventory and quotas]
  App --> B[Writer B PostgreSQL<br/>Odd product inventory and quotas]
```

- The existing `db-primary` in the experimental project owns buyers, orders, line items, the SKU ownership map, global idempotency claims, and transaction decisions. A separate coordinator connection records decisions independently of all prepared transactions. The two inventory nodes run independent writable PostgreSQL 16 instances on separate named volumes. A owns even product IDs and B owns odd IDs. Both enforce assignment in PostgreSQL. All participants verify the expected fixture identity and role before accepting writes.
- Price, sale window, stock and user/product quota come from the owning shard while the product is locked. Coordinator products retain metadata and the foreign-key target. The coordinator inserts one order with all line items using the locked shard prices. Each participant writes a durable commit marker containing the normalized request hash in the same transaction as its business changes. A missing or contradictory marker or preparation record prevents successful confirmation.
- The public checkout, catalog and history addresses remain the same. History and receipt lookup include only completed COMMIT claims. The experimental catalog can read different transaction boundaries across its two owners during branch completion. Expose the in-doubt state for operators. Durable coordinator SKU fences block conflicting checkouts through this interval, including after the first branch commits. No claim of a globally serializable catalog snapshot is made.
- The default application mode is single-writer. Only a separate fixture overlay supplies the shard identities, network hosts and a bounded `max_prepared_transactions`. The choice to enable prepared transactions applies to the experimental databases only. The fixture has no shard standby promotion or production data migration path.

## Protocol and crash consistency

1. Normalize the cart with the existing validator, sort items by product ID and hash the complete canonical user, payment and line-item payload. Acquire a PostgreSQL session advisory lock for the key on a pinned decision connection. Insert the claim with this hash, routed participant set and product IDs. A duplicate key with another hash returns `409 IDEMPOTENCY_CONFLICT`. An equivalent duplicate reads or reconciles the existing claim. It does not create another transaction.
2. Acquire durable fences for all affected SKUs in one short coordinator transaction. Keyed SQL locks are acquired in ascending SKU order to serialize fence acquisition. A steady-state contender waits for the fences for a bounded time. During an in-doubt event an occupied fence prevents overlapping writes. Acquire pinned participant connections and their separately namespaced advisory locks in fixed role order before opening branch transactions. Re-check the claim on the original decision session once all branch locks are held. Within each owner, lock existing product rows in ascending order.
3. Validate the cart and stage shard inventory and quota deltas. Stage one coordinator order and all line items, and insert the matching markers in their respective branches. Each branch has a fixed identifier derived from the UUID and its role. Prepare all required branches. Commit eligibility requires successful PREPARE from every participant.
4. Persist an immutable COMMIT decision on the independent coordinator connection, with durable PostgreSQL commit settings. A failure before that decision allows only ABORT once the claim and branch locks prove the previous owner has relinquished control. ABORT is persisted before prepared rollbacks. A connection error around the decision never justifies assuming it failed. A reconciler must read the persisted decision.
5. With COMMIT, finish each prepared branch and verify its committed marker. With ABORT, roll back prepared branches and verify that no committed branch marker exists. If a required node is unavailable or the evidence contradicts the decision, keep the claim incomplete and the SKU fence in place. Complete the claim and release all SKU fences atomically on the coordinator. The API returns 201 for a newly completed purchase or 200 for an equivalent committed replay. A pending response is 503 `CHECKOUT_IN_DOUBT` with `Retry-After`; an aborted key replays its stored business rejection or `409 CHECKOUT_ABORTED`.
6. Recovery polls a bounded set of incomplete claims through a database-elected recovery session. It attempts the same per-key decision lock before touching branches. Branches use separate session advisory locks from the coordinator's decision lock, including the order branch on the same database. An old process that lost its decision connection cannot use a replacement connection for that attempt. If a recoverer overtakes it before it acquired its branch locks, the old process fails its mandatory re-check. If the old process already passed that check, the recoverer cannot pass the branch fence until the sessions have released those locks. A PREPARE whose response was lost is found through `pg_prepared_xacts`, regardless of the client's last observation. A durable decision remains authoritative across repeated recovery attempts.

| Last durable state before interruption | Recovery action | Customer-visible state |
|---|---|---|
| No claim | A later equivalent request can create the claim. | No confirmed purchase. |
| Claim, no branch prepared | Fence and verify branches, persist ABORT and finish. | Aborted, no stock delta. |
| Some branches prepared, no decision | Fence all branches, persist ABORT and roll back every recorded preparation. | No confirmed purchase. |
| All branches prepared, no decision | Persist ABORT after fencing the old owner. Roll back all prepared branches. | No confirmed purchase. |
| COMMIT, some branch commits incomplete | Finish COMMIT for remaining prepared branches, validate markers and finalize. | Pending until every marker is verified. |
| COMMIT, all branch markers present | Verify markers, finalize claim and release fences. | Same receipt remains recoverable. |
| Claim already completed, response lost | Return the committed receipt without another mutation. | One confirmed order. |
| Missing or contradictory node state | Fail closed and retain decision, fences and evidence. | Pending, no success response. |

Prepared transactions keep PostgreSQL locks. The lab bounds concurrent pool clients and prepared slots, and monitors pending count, age, node health and prepared transactions. A database outage can prolong a pending checkout until its node returns. Recovery never changes a recorded decision and never guesses from elapsed time. [PostgreSQL two-phase transactions](https://www.postgresql.org/docs/16/two-phase.html) · [PREPARE hazards](https://www.postgresql.org/docs/16/sql-prepare-transaction.html) · [Prepared activity view](https://www.postgresql.org/docs/16/view-pg-prepared-xacts.html) · [Commit prepared](https://www.postgresql.org/docs/16/sql-commit-prepared.html) · [Rollback prepared](https://www.postgresql.org/docs/16/sql-rollback-prepared.html)

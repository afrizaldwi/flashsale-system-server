# Capacity design for two distinct objectives

One million concurrent users have not been physically tested on the laptop. All rates and unit capacities in this section are hypothetical inputs or calculated demand. See scripts/scale-capacity.cjs and results/scale-optimization/capacity.json. Run node scripts/scale-capacity.cjs [overrides.json] to change any scenario or common input. The closed-loop VU trials in report 04 answer a different question.

| Assumption | Low | Base | High checkout stress |
|---|---:|---:|---:|
|Event length in minutes|120|60|30|
|Mean session in seconds|60|120|180|
|Peak active fraction of 1M visitors|2%|10%|40%|
|Logical requests per active user/s|0.2|0.5|1|
|Browse / checkout share|95/5|90/10|10/90|
|Visitors completing one order|1%|5%|15%|
|Average cart lines|1|2|4|
|Extra checkout retries|2%|10%|25%|
|Catalog cache hit ratio|99%|97%|90%|

Each visitor has one session. Requests per session equal session length times request rate. One order per converting visitor is assumed. Multiple attempts per session are allowed; the high case is deliberately severe. Mean arrivals equal visitors / event seconds. Mean active users equal arrivals times session seconds. Peak active users equal visitors times peak fraction in A and exactly one million in B. B is an independent concurrency scenario. A peak cannot persist for the entire event unless there are enough session-seconds.

For active population U and per-user request rate r, R = U r, browse = R times read share, new checkout attempts D = R minus browse, submission load = D(1+retry). Deduplicate retries before durable processing. Worst-case required admission and processing both equal D commands/s. The upper bound assumes every new attempt enters the queue, including orders that ultimately fail. Conversion controls total purchase storage separately. Origin catalog load equals browse times miss probability. Status polling adds D times mean pending lifetime / polling interval. Admission above service capacity causes backlog to grow at their difference per second. Time to drain a burst of B commands at a spare rate S is B/S.

| Scenario | A mean arrivals/s | A event attempts | A completed orders | A peak logical RPS / new checkout/s | B peak logical RPS / new checkout/s |
|---|---:|---:|---:|---:|---:|
|Low|139|600,000|10,000|4,000 / 200|200,000 / 10,000|
|Base|278|6,000,000|50,000|50,000 / 5,000|500,000 / 50,000|
|High|556|162,000,000|150,000|400,000 / 360,000|1,000,000 / 900,000|

B base needs 450,000 browse/s, 13,500 catalog misses/s, 55,000 checkout submissions/s and, assuming five seconds pending and two seconds between polls, 125,000 status polls/s. The edge and API must jointly handle 630,000 requests/s before static assets or waiting-room traffic. Waiting users W polling every t seconds contribute another W/t. Jitter or server push changes connection and request budgets. At 4 KiB per reply the base response traffic alone is about 2.58 GB/s; add TLS, ingress, asset sizes, replication and inter-partition traffic from measurements. One million active users with one connection each requires one million live connection slots plus failover headroom.

For planning only, assume 250 whole-command equivalents/s per database partition at this scenario's cart mix, 25/s per worker lane, 2,000/s per queue partition, and target 65% utilization. Counts equal ceil(D / (unit rate times utilization)). In B base this yields 308 database partitions, 3,077 worker lanes and 39 queue partitions. In B high it yields 5,539, 55,385 and 693. Unit rates must be recalibrated for cart size, durable replication, indexes, reservations, skew and tail latency. For a SKU receiving fraction h of attempts, its owner must sustain D h inventory operations/s; adding unrelated partitions cannot repair an overloaded owner. If measured owner capacity falls short, cap admission for that SKU or validate disjoint stock allocations. Worker counts assume independent capacity up to the database limit. A bound of D times five seconds permits 250,000 pending commands at B base. The oldest age gate and measured service time are also required.

Assume 2 KiB per durable attempt including status and 256 B per confirmed line, three physical copies and seven events retained. Retained bytes = 7 × 3 × (event attempts × 2048 + converted visitors × lines × 256). A low/base/high gives approximately 25.9 GB / 258.6 GB / 6.97 TB. This is a payload budget. WAL, MVCC dead tuples, indexes, backups, object assets and compaction need measured allowances. For B choose a peak duration before converting throughput to storage. Repeated failed attempts can dominate the budget.

## Logical deployment and request flow

```mermaid
flowchart LR
 Users --> Entry[Regional entry and CDN]
 Entry --> Assets[Two caching edges / object origin]
 Entry --> Catalog[Stateless catalog APIs]
 Catalog --> Cache[Versioned regional catalog cache]
 Cache --> Readers[Read replicas]
 Entry --> Room[Partitioned waiting room]
 Room --> API[Checkout APIs]
 API --> Q[Durable command partitions]
 Q --> Workers[Bounded workers by ownership]
 Workers --> Owners[Inventory owners]
 Workers --> Orders[Durable order decisions]
 Orders --> Status[Status read models]
 Status --> Users
```

```mermaid
sequenceDiagram
 participant U as Browser
 participant A as Admission/API
 participant Q as Durable queue
 participant W as Worker
 participant D as Order and inventory authority
 U->>A: Cart, identity, stable key
 A-->>U: Waiting ticket or overload if capacity exhausted
 A->>Q: Persist admitted command
 Q-->>A: Durable acceptance
 U->>A: Poll signed ticket with jitter
 A-->>U: PENDING
 Q->>W: Claim eligible command
 W->>D: Validate and record complete decision
 D-->>W: Committed receipt or rejection
 W->>Q: Store result and acknowledge
 U->>A: Read terminal status
 A-->>U: Confirmed receipt or rejection
```

## State and ownership

```mermaid
stateDiagram-v2
 [*] --> WAITING
 [*] --> PENDING
 WAITING --> EXPIRED
 WAITING --> PENDING
 PENDING --> PENDING: transient error or interrupted claim
 PENDING --> DEAD: retry budget exhausted
 DEAD --> PENDING: audited redrive
 PENDING --> REJECTED
 PENDING --> CONFIRMED
```

```mermaid
flowchart TD
 Route[Sale and SKU ownership registry with epochs] --> P1[Partition A sole writer for SKU A]
 Route --> P2[Partition B sole writer for SKU B]
 Cart[Multi-item order state] --> R1[Reserve A with stable reservation ID]
 Cart --> R2[Reserve B with stable reservation ID]
 R1 --> P1
 R2 --> P2
 Cart --> Decision[Durable confirm or release decision]
 Decision --> P1
 Decision --> P2
```

Scale-out uses stateless API fleets across zones, partitioned ticket counters with leased quotas, queue partitions keyed by sale/order ID, and an inventory ownership map with fencing epochs. Set the sum of all outstanding admission budgets to the measured write budget. Reclaim a budget after lease expiry and fencing. Catalog metadata and campaign versions invalidate on change; as design assumptions use 30 s metadata TTL, 2 s displayed stock TTL, and an event-driven purge on price or campaign changes. Transactional checkout always verifies current price, sale window, quota and stock. Locally the existing catalog WAL sampler and replicas serve reads; static MinIO assets use two caching edges. A Redis catalog cache is a scale-out candidate subject to a measured hit ratio and tolerated staleness.

A cross-owner cart needs an order coordinator with a durable state machine. Reserve under one writer per owner using a stable order/line ID. Persist the irreversible confirm decision only after all owners acknowledged durable reservations; retry finalization until every owner reflects it. Aborts release all held rights once using a unique release record. A reservation reaching TTL consults the authoritative decision before release. During a network partition an owner with an uncertain decision must retain the hold. Send the customer a confirmed receipt after all required lines are durably decided. This is business-level all-or-nothing with temporary holds. Local PostgreSQL provides single-database ACID and has no reservation expiry path.

## Failure and recovery

```mermaid
flowchart LR
 Loss[Zone or primary loss] --> Fence[Stop intake and fence old writers]
 Fence --> Recover[Promote quorum survivor or restore backup and WAL]
 Recover --> Compare[Compare accepted-key ledger with decisions and stock rights]
 Compare --> Resume[Replay pending commands and unfinished decisions]
 Compare --> Missing[Quarantine missing or conflicting acknowledgements]
 Resume --> Verify[Audit stock, duplicate keys and all cart lines]
 Verify --> Reopen[Reopen admission gradually]
```

For the multi-host proposal, replicate durable queues and decisions synchronously across three zones, route writes to the current owner epoch and keep an independent immutable acceptance/receipt ledger. Cross-region asynchronous WAL shipping introduces a regional RPO equal to the last verified contiguous receipt prefix. Fence the old region before activating the recovery region. Restore each owner, queue, decision store and ownership epoch to a consistent checkpoint, then reconcile with the independent ledger. Fail closed on missing decisions. For lossless regional acknowledgement the acknowledgement protocol and latency budget would have to include durable remote quorum. Local dump tests cannot certify that property. Trace each hop with the immutable command key, measure oldest age and queue depths per partition, sampled lock/pool waits, accepted and terminal rates, and stop intake when predicted dwell exceeds budget. Multi-region routing, authenticated admission, globally partitioned state, escrow, cross-owner compensation, independent ledger and quorum durability remain design-only.



## Shared session continuity

The lecturer explicitly asked whether a customer routed to Backend 1 remains recognized after Backend 1 fails and Nginx routes the next request to Backend 2. The next local implementation will add a **minimal Redis-backed demo session** to demonstrate this behavior. Redis will store session state only; it will not become the authoritative store for orders, payment decisions or inventory. A protected request must fail closed if its session cannot be validated. Session loss may require re-login, but must not alter committed order or stock state.

The current active Compose topology does not yet include a Redis session service or an end-to-end shared login flow. The source has Redis client/dependency code for other experiments, but that does not establish active session continuity. The Redis session feature is approved next-cycle scope and must be labelled unimplemented until a two-backend failover test passes.

## Product-owned database partitions: design candidate, not an accepted implementation

A scalable write design may use multiple PostgreSQL partitions where each partition is the sole writer for a disjoint SKU ownership set. This is different from multiple primaries writing the same inventory rows. A request is routed to the owner of each SKU; read replicas may serve eligible reads for that owner.

The existing Stage C experiment already tested two independent inventory writers and a central coordinator using a generic prepare/commit protocol. Its correctness/fault cases passed, but matched cross-shard checkout throughput fell by approximately 82–86% and the heavy workload error rates were unacceptable. That specific protocol is rejected as the default. The product-owned reservation/compensation sequence shown above remains a design hypothesis only; it requires durable decision state, ownership epochs/fencing, idempotent reserve/release, recovery of in-doubt carts, and complete stock/order reconciliation before implementation can be accepted.

A queue is not automatically required. The PostgreSQL-backed waiting-room prototype reduced technical error rates mainly by returning large numbers of HTTP 429/202 responses while committed throughput fell. Any future durable admission layer must be independently justified, must not count PENDING as an order, and must be compared against the synchronous baseline using committed receipts and queue dwell.

## Capacity-model interpretation

The base one-million-total-visitor model assumes a one-hour event, 10% peak active fraction, 0.5 logical requests per active user per second and a 90:10 browse/checkout mix. It estimates about 278 mean arrivals/s, 100,000 peak active users, 50,000 peak logical requests/s and 5,000 new checkout attempts/s.

The separate one-million-simultaneous-active-user base model estimates 500,000 logical requests/s and 50,000 new checkout attempts/s. With the stated retry and status-poll assumptions, the illustrative edge/API request budget rises to about 630,000 requests/s. This is a different scenario from one million total event visitors.

The model's unit capacities (250 whole-command equivalents/s per database partition, 25/s per worker lane and 2,000/s per queue partition) are unmeasured inputs. The derived 308 database partitions, 3,077 worker lanes and 39 queue partitions for the base simultaneous-user scenario are sensitivity calculations only, not recommended production counts. Recalibrate these values from independent multi-host measurements before using them for sizing.

## Current local versus proposed multi-host boundary

| Capability | Current local project | Million-user design direction |
|---|---|---|
| Ingress | One Nginx ingress on one Docker host | Regional/distributed ingress and failure domains |
| Backend | Stateless Express pool, 2–6 containers | Horizontally scaled API fleet across hosts/zones |
| Session | Seeded demo buyer identity; no active shared Redis login session | Shared session store (Redis candidate) or signed stateless identity |
| Database writes | One PostgreSQL primary; async standby | Product-owned write partitions, one writer per partition, replicas per owner |
| Multi-item cross-owner cart | Single-database ACID only in default path | Durable reservation/decision/compensation protocol, not yet proven |
| Admission queue | PostgreSQL-backed prototype rejected as default | Optional independently durable queue only if measured and justified |
| CDN | MinIO + two Nginx edges on one host; `/assets/` only | Regional edge distribution and full versioned static-asset delivery |
| DR | Local dump, checksum, metadata and standby promotion | Independent failure domains, WAL/PITR, quorum durability and external receipt reconciliation |

No million-user workload has been physically tested. The laptop's Docker containers share CPU, memory, storage and network resources. The architecture remains a design/capacity model until tested on independent hosts.

## Engineering cycle c5bea330

Recalculated low/base/high outputs are in results/engineering-cycle-20261121-c5bea330/capacity.json. The independent local session failover is now demonstrated on two Express replicas and one dedicated Redis service. Redis owns opaque expiring session mappings. A lost backend needs no session transfer. Loss of Redis requires re-login. PostgreSQL remains the source for authoritative address, order, simulated payment and inventory. The regional ingress, distributed queues, product ownership epochs and multi-host recovery capacity remain proposals.

### Component ownership and recovery

| Component and responsibility | State owned | Unit of scale and limiting failure | Consistency and recovery | Evidence boundary |
|---|---|---|---|---|
| Regional ingress and edges serve public static content | Versioned cached bytes | Edge footprint, bandwidth and hot objects | Immutable object keys, purge mutable metadata and repopulate from verified origin | Two edges and origin local. Multi-region proposed |
| API executes buyer operations | No authoritative business state in process | Replicas, pools and admission limits | Retry by original key after draining a failed peer | Two-replica failover local |
| Session service validates buyer | Expiring token hashes and buyer IDs | Memory, connections, regional store availability | Fail closed, re-login after loss, revoke on logout | Shared Redis local. Regional replication proposed |
| Catalog serves display data | Cached products and eligible replica views | Reader count, lag and hot keys | Withdraw stale readers. Validate final price and stock on owner | Replica reads local. Regional caches proposed |
| Admission bounds offered work | Leases, counters and retry budgets | Per-sale or SKU budget. Global counters can serialize traffic | Fence old leases and reconstruct budgets before reopening | Distributed admission proposed |
| Optional broker persists accepted commands | Key, canonical request, durable acceptance and offsets | Partitions, dwell and backlog | Quorum persistence before 202, deduplicate and drain from offsets | Local queue rejected. Independent broker proposed |
| Bounded workers execute commands | Transient claims | Lanes per partition until the owner saturates | Reclaim expired claims, check decision before retry | Future scale design |
| SKU owners serialize stock/quota updates | SKU quantities, reservations, epochs and finalization markers | Disjoint owner partitions. A hot SKU remains bounded by one owner | Replicate each owner, fence promotion and reconcile every reserved unit | Single primary local. Multi-owner proposal rejected for deployment |
| Decision home publishes terminal receipts | Key, immutable payload hash, owner set and durable decision | Homes partitioned by key. Cross-owner coordination and history fanout limit capacity | Never expose a partial cart. Rebuild from replicated decisions and owner finalizations | Local SQL receipts tested. Distributed homes proposed |
| Recovery services restore damaged stores | Base backups, WAL, timeline metadata and independent receipt evidence | Archive bandwidth, retention and restore time | Verify chain, fence old writer, restore, reconcile and re-establish redundancy | Single-host PITR tested. Independent site proposed |
| Observability and capacity control measure demand | Sampled metrics, audits and capacity assumptions | Telemetry cardinality and collection overhead | Rebuild dashboards from retained events. Require measured headroom before scale-out | Local k6, host, Nginx and SQL samples. Regional capacity hypothetical |

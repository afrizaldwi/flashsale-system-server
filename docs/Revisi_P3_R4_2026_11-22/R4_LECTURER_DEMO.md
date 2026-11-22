# R4 architecture and lecturer demo

The retained deployment uses one PostgreSQL primary for checkout. The R4 fixture tested independent buyer writers with escrowed inventory. Both used one transaction for every cart. The matched comparison found no repeatable escrow gain that also met the adoption targets.

```mermaid
flowchart TB
  Browser["Buyer browser"]
  Load["k6 · synthetic buyer traffic"]

  subgraph Default["Retained P1–P5 deployment and control"]
    Ingress["Nginx ingress · HTTP load balancer"]
    App["Stateless Express replicas · auth, catalog, checkout and receipts"]
    Sessions["Redis · shared sessions"]
    Primary["PostgreSQL primary · authoritative orders and stock"]
    Readers["R1 and optional R2/R3 · asynchronous read replicas"]
    Controller["Backend autoscaling controller · CPU, DB and DR guards"]
    CDN["Two Nginx CDN edges · versioned static assets"]
    MinIO["MinIO asset origin"]
    Artifacts["Verified physical backup and archived WAL"]
    Ledger["P4 fixture · client acknowledgment ledger"]
    Recovery["P4 fixture · fence, promote or restore, reconcile receipts"]

    Ingress --> App
    App <-->|session cookies and identity| Sessions
    App -->|checkout, receipt and catalog fallback| Primary
    App -->|eligible catalog read| Readers
    Primary -->|streaming WAL| Readers
    Controller -.->|observe and change backend count| App
    Ingress -->|asset requests| CDN
    CDN -->|cache miss| MinIO
    Ingress -.->|asset fallback| App
    Primary --> Artifacts --> Recovery
    Ledger --> Recovery
    Recovery -.->|verify the recovered writer| Primary
  end

  subgraph Experiment["Isolated R4 buyer-affinity and escrow fixture"]
    TestIngress["Fixture Nginx ingress"]
    TestApp["Stateless Express replicas · route by authenticated buyer bucket"]
    TestSessions["Fixture Redis"]
    Registry["PostgreSQL metadata registry · epoch, key binding and transfer intent"]
    A["Writer A · local cart, quota, receipt and allocated rights per SKU"]
    B["Writer B · local cart, quota, receipt and allocated rights per SKU"]
    Transfer["Fixture transfer worker · durable debit then idempotent credit"]
    Copies["Separate backup, WAL and verified recovery cut per writer"]

    TestIngress --> TestApp
    TestApp <-->|sessions| TestSessions
    TestApp <-->|resolve bucket and key owner| Registry
    TestApp -->|owner and epoch check| A
    TestApp -->|owner and epoch check| B
    A -.->|catalog stock observation| TestApp
    B -.->|catalog stock observation| TestApp
    Registry --- Transfer
    Transfer --> A
    Transfer --> B
    A --> Copies
    B --> Copies
  end

  Browser --> Ingress
  Load -->|matched control arm| Ingress
  Load -->|matched candidate arm| TestIngress
  Load -.->|P4 drill records observed HTTP 201| Ledger
```

## Walk through one order

1. Browse the catalog, establish a session, and send a two-item cart with a unique idempotency key. Show that the confirmed order uses the server price, the buyer's default address, and simulated payment. Read it back using the same buyer session.
2. Explain why adding another reader spreads eligible catalog reads while the primary still commits all carts. Explain why the Nginx load balancer and the controller are different processes.
3. In the R4 fixture, follow the same checkout to its buyer writer. Each writer has allocations of all sale SKUs. One writer commits every line and stores the receipt. The registry records ownership and key binding.
4. Show R24's 500 attempts against 50 units. Writer A committed 17, writer B committed 33, and the other 450 attempts returned SOLD_OUT. Show the independent conservation audit, then the physical restore of writer A and replay of its post-backup receipt.
5. Use the matched R25 evidence for throughput and latency. Report strict H separately from the paced A and C profiles. Show actual observed VUs, workload mix, confirmed orders, the denominator for technical errors, and the worst repeated result. Leave the capacity discussion to the scenario model and its assumptions.

[Request routes and requirements](R19.md) · [Write ownership and recovery protocol](R22.md) · [Live correctness and fault evidence](R24.md) · [Matched performance method](R25.md)

[Measured performance](R4_PERFORMANCE_COMPARISON.md) · [Capacity assumptions](R4_ONE_MILLION_CAPACITY_MODEL.md) · [Adoption decision](R4_ADOPTION_DECISION.md)

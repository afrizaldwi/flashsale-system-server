# Flash Sale P3 R4 engineering evidence

R4 evaluates buyer-affinity sharding with escrowed inventory. The production-default single-primary topology is the control. The candidate runs in explicitly scoped, synthetic Docker fixtures.

| Checkpoint | Evidence |
| --- | --- |
| R18 Intake and protected custody | [Inventory and baseline](R18.md) |
| R19 Requirements and user workflow | [Traceability and the default request path](R19.md) |
| R20 Reproduced workload gaps | [Corrected pacing, active work and ingress placement](R20.md) |
| R21 Database capacity and alternatives | [Single-primary and matched read-replica measurements](R21.md) |
| R22 Design gate | [Checkout, inventory transfers and recovery protocol](R22.md) |
| R23 Isolated implementation | [Live startup checks](R23.md) |
| R24 Deterministic correctness and recovery | [Measured correctness, fault and restore checks](R24.md) |
| R25 Matched performance | [Thirty matched pairs and gate results](R25.md) |
| R26 Stateful and application scaling | [Writer lifecycle, autoscaler and checkout comparison](R26.md) |
| R27 Recovery, P1–P5 and custody | [Writer restores, retained-topology tests and teardown](R27.md) |
| R28 Handoff and capacity | [Calibration, final scope and artifact index](R28.md) |

[Architecture alternatives](R4_ARCHITECTURE_DECISION.md) · [Architecture diagram and demo](R4_LECTURER_DEMO.md) · [Correctness and recovery](R4_CORRECTNESS_AND_RECOVERY.md) · [Trial catalog](TRIALS.md) · [Raw R4 results](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/)

[Adoption decision](R4_ADOPTION_DECISION.md) · [Performance, CSV and plots](R4_PERFORMANCE_COMPARISON.md) · [One-million-user capacity model](R4_ONE_MILLION_CAPACITY_MODEL.md) · [Final SHA-256 manifest](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/baseline/final-evidence-sha256.csv)

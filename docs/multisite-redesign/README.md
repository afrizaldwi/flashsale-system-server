# TEDUH — multi-site redesign (C1 design baseline)
**Date:** 2026-11-25 | **Status:** proposed governing design, not deployed or benchmarked

Repository: https://github.com/afrizaldwi/flashsale-system-server ; reference branch `master`, commit `81109fa05755ca1690746e04592b43ed0bfff215`. Recheck local HEAD and working tree before implementation. Extract this pack into the repository root. It adds a new documentation directory and a root goal prompt; it does not replace existing source, reports, data or evidence.

Read in order:
1. [Architecture](01_ARCHITECTURE_SPECIFICATION.md)
2. [Database sharding](02_DATABASE_SHARDING_DESIGN.md)
3. [Multi-site topology](03_MULTI_SITE_TOPOLOGY.md)
4. [High availability](04_HIGH_AVAILABILITY_DESIGN.md)
5. [Disaster recovery plan](05_DISASTER_RECOVERY_PLAN.md)
6. [Scaling strategy](06_SCALING_STRATEGY.md)
7. [Acceptance criteria](07_ACCEPTANCE_CRITERIA.md)
8. [Implementation checkpoints](08_IMPLEMENTATION_CHECKPOINTS.md) — persistent progress ledger
9. [Lecturer requirements](09_LECTURER_REQUIREMENTS_TRACEABILITY.md)
10. [Capacity model](10_ONE_MILLION_CAPACITY_MODEL.md)
11. [Source audit and references](11_SOURCE_AUDIT_AND_REFERENCES.md)
12. [Editable diagrams](diagrams/TEDUH_MULTI_SITE.drawio) — 12 canonical pages (`diagram_01`–`diagram_12`) updated to reflect actual deployment (`N=3`, `31` containers, `Cand 4a`).

The root `ANTIGRAVITY_GOAL_TEDUH_MULTISITE.md` is the agent's goal instruction. The checkout path must not revert to one global writer. The source audit is read-only and partial; C0 must be revalidated against the actual local workspace. C1 is drafted, not accepted until feasibility checks, diagrams and outstanding implementation decisions are reconciled. Final course reports must be in Indonesian across **5 academic meetings / 6 reports** (`01_P1_Spesifikasi_Arsitektur_Sistem`, `02_P1_Disaster_Recovery_Plan`, `03_P2_Containerization`, `04_P3_Stress_Testing_dan_Autoscaling`, `05_P4_Disaster_Recovery_Test_dan_Restore`, `06_P5_Content_Delivery_Network`), with measured evidence and diagrams consistent across all 6 reports (`diagram_01` in 6/6).

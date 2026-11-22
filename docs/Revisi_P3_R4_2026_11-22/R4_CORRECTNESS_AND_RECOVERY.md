# R4 correctness and recovery

The two-writer fixture passed the R24 checkout, stock, quota, idempotency, ownership, transfer, in-flight failure and local physical recovery gates. Each witnessed successful cart committed all its items on one buyer writer. The registry fenced the prior writer incarnation before the replacement could accept affected checkout traffic. [R24 measured cases and recovery evidence](R24.md)

The tested recovery scope was one PostgreSQL writer restored on one host beside its live peer and registry. It relied on a sealed, verified cut and the source writer's removal. It establishes a local operation for that failure case. Registry loss, simultaneous writer loss, unarchived acknowledged orders, and host loss require independent recovery evidence. [Recovery protocol](R22.md)

The subsequent lifecycle drill safely added and retired C while preserving buyer receipts and inventory rights. R27 then restored B with its own physical and WAL evidence. The registry rejected A's witness for B. The final audit reconciled 74 orders and 77 lines with zero violations. [Shard lifecycle](R26.md) · [Writer B and retained P4 drills](R27.md)

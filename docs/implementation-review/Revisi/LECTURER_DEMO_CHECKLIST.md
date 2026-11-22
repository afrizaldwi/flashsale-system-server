# Local demonstration

1. Use a fresh disposable Compose project and a loopback-only port. Supply synthetic PostgreSQL credentials through environment variables and leave persistent deployments running.
2. Open the storefront and select a demo account. Add two products, confirm the database address and select a simulated payment method. The receipt records SIMULATED_PAID and an authoritative total. Open order history and refresh the page.
3. Run tests/session-failover.cjs with COMPOSE_PROJECT_NAME set to a fresh fs-cycle-xxxxxxxx fixture with two backend replicas. The harness verifies the surviving backend via ingress and restarts the original peer. A Redis restart requires selecting a demo account again.
4. Compare the two 60-second 1,000-VU trials with their database audits in the cycle evidence. An HTTP 201 receipt counts as a commit. Replays, rejections and transport errors are different outcomes.
5. Show DR results from the completed disposable incidents. Review the verified base, named WAL boundary, pre-replay gap and final ledger. Do not demonstrate a fault against the persistent project.
6. Show the same-origin versioned asset request in the network inspector. Compare X-Edge-Id and X-Cache-Status with the direct-control path.

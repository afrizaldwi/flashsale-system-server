# Post-Implementation Change Summary

- `tests/final-c3.cjs` records the live backend lifecycle, checkout and replay integrity, and matched load retests in one isolated Compose project.
- `tests/persistent-acceptance.cjs` compares deployed application files with local source, refreshes only the backend service if its image is stale, and verifies application and data preservation.
- The persistent backend service was rebuilt from current source and only its two containers were recreated. The remaining service identities, volume names, database fingerprints and backup checksum verified unchanged. The workload investigation retained the existing PostgreSQL, pool and admission limits.

- `backend/src/config/db.js` coalesces writer WAL checks while retaining standby eligibility and degraded-reader behavior.
- `backend/src/api/checkout.js` combines the prior-quantity and database-clock lookups under the existing stock locks. The checkout receipt-projection experiment was reverted after all six focused load trials regressed against the retained build.
- `scripts/scale-backends.cjs` adds explicitly scoped local mode and a read-only dry run. It preserves the live reader list when adding a backend. `scripts/scaling-scope.cjs` shares identity checks with the reader controller, which can inspect the persistent deployment in read-only mode. Default scaling thresholds are retained.
- `scripts/topology-lock.cjs` coordinates backend and reader topology changes with the DR runner on the same workstation and project. `tests/topology-lock.test.cjs` exercises contention across the actual three script entry points.
- `scripts/p3-fixture.cjs` and `tests/full-verify.ps1` reset synthetic state between compared trials and record the reset. `tests/stress-test.js` separately records 503s, gateway errors, transport refusals, timeouts and remaining unexpected responses.
- `scripts/dr-fixture.cjs` uses explicit module extensions, scoped optional teardown, and richer incident evidence. Its final timing verdict enforces both DR objectives after collecting recovery evidence. `scripts/audit-dr-archive.cjs` independently compares historical and enhanced receipt data against the verified dump.
- `frontend/styles.css`, `frontend/storefront-views.css` and `frontend/storefront-ui.js` constrain recommendation content to the cart width. `tests/e2e/rebuild.test.cjs` checks empty and populated carts at 320, 390 and 834 viewport pixels. `tests/catalog-wal.test.cjs` exercises coalescing, expiry and writer loss. The limited-stock fixture checks 500 unique attempts against 50 units.
- `tests/e2e/lib/cdp.js` retries Chromium profile cleanup while Windows releases file handles. `tests/verify-rebuild.ps1` verifies fixture network cleanup along with containers and volumes.
- `tests/p3-reader-live.cjs` reports the last catalog probe on failure and verifies network cleanup. The two-container run exercises WAL lag withdrawal, re-entry and both database outage paths.
- `tests/p5-edge-smoke.cjs` can reuse existing fixture images for TTL and origin recovery checks and verifies network cleanup alongside its container and volume checks.
- `.gitignore` covers local env variants and nested dump artifacts. `FLASH_SALE_SYSTEM_SPEC.md` identifies itself as an archived design and points to current requirements.
- The Markdown and Word implementation handoffs report the latest P3, P4 and P5 results and point to the current acceptance matrix. The original design files, seed images and saved database dump still match their recorded hashes.

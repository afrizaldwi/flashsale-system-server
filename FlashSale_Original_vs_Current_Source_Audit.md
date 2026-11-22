# Flash Sale E-Commerce — Original vs. Current Source Comparison

This document records an **independent, read-only SHA-256 file comparison** between the user-supplied original baseline `Flash-sale_E-Commerce.tar.gz` and the later Codex-produced `Flash-sale_E-Commerce(1).zip`. Both archives were available in the same ChatGPT session.

**Scope:** Source/configuration and textual documentation files only. Excludes `.env*` credentials, `node_modules/`, binary media, dumps, results and backups. No project files or Docker resources were changed. Do not interpret these file comparisons as runtime test results.

Original archive SHA-256: `75f7343a54e9958929e09cc7cb50a0ea7d1e084c4e11a4a068f74d250ebfe477`
Current archive SHA-256: `5a5f15dbe0323af027051789c5400474ed1d26dea1a1dcbb3ce87e2ad9c7bef9`

## Summary

| Measure | Count |
|---|---:|
| Textual source/config/docs files in original | 48 |
| Textual source/config/docs files in current | 117 |
| Modified existing paths | 27 |
| Newly added paths | 69 |
| Removed paths | 0 |
| Unchanged existing paths | 21 |

## Interpretation

- The original archive **exists** in this review context; a separate Codex environment may still not have access to it unless the user supplies the archive or this report.
- This report satisfies *source-file provenance and change comparison* only. It does not substitute for migration testing, Docker validation, or independent acceptance checks.
- If local Codex cannot inspect the actual archive, label the detailed semantic compatibility comparison **not independently reproduced in Codex**; do not mark a test as passed solely based on this report.

## Modified source/configuration/document paths

- `.gitignore` — old `3c346571158c`, new `b836ad8b320e`
- `FLASH_SALE_SYSTEM_SPEC.md` — old `085a0f8c004d`, new `bf53345d4a89`
- `README.md` — old `3205f7356703`, new `de3b0672546d`
- `backend/src/api/server.js` — old `1ce8511749a4`, new `1bf43e7a7be7`
- `backend/src/config/db.js` — old `7e3ba7caf80a`, new `0e2de072b511`
- `database/audit.sql` — old `c69db761f217`, new `537bb5f2b3ea`
- `database/init.sql` — old `a21725b4dbcb`, new `24b502bf3d84`
- `docker-compose.yml` — old `7db3412ed964`, new `3a1a308c6ab7`
- `frontend/app.js` — old `6c2b558f0cf8`, new `1d93d32873b0`
- `frontend/index.html` — old `7dcba60c006d`, new `db579bacb341`
- `frontend/monitor.html` — old `3214436c9d18`, new `177881dc3717`
- `frontend/monitor.js` — old `024449c110ca`, new `dcb3a3a773e1`
- `frontend/storefront-checkout.js` — old `93c3f301243f`, new `b0d702fad32b`
- `frontend/storefront-screens.js` — old `7787b41f0893`, new `fb684afa59cd`
- `frontend/storefront-state.js` — old `c39898ae222c`, new `fb1a3919e4e3`
- `frontend/storefront-ui.js` — old `4804fb331fd2`, new `45e5c01914d0`
- `frontend/storefront-views.css` — old `e688e769e97c`, new `5890cae896bf`
- `frontend/styles.css` — old `0aee809393f1`, new `70ffe47e5626`
- `nginx/cdn.conf` — old `f72a9716d15e`, new `e5d99f3c3d78`
- `nginx/lb.conf` — old `e10be784dedd`, new `74de5ab10e2b`
- `scripts/backup.sh` — old `1ca244b6859f`, new `ce423f17472d`
- `scripts/init-minio.sh` — old `abc994d68d02`, new `8231783fe49e`
- `scripts/recover.sh` — old `14f64fc91a60`, new `3bdbde78ecd7`
- `tests/cdn-stress-test.js` — old `e4a2f6cf192e`, new `e2919b3a21e7`
- `tests/e2e/lib/cdp.js` — old `fb5d09010c9e`, new `2f449d558872`
- `tests/e2e/run-e2e.js` — old `8c0528858d56`, new `93ab51cd7d09`
- `tests/stress-test.js` — old `7dc990ac94fd`, new `75fdc5b3f2ac`

## Added paths

- `backend/.dockerignore` — `2098e486965f`
- `backend/src/api/checkout.js` — `267aac154acc`
- `database/migration/README.md` — `e6d12c118537`
- `database/replica.sh` — `346c94792031`
- `database/replication-init.sh` — `4ff0e49997c6`
- `database/schema.sql` — `8c29a2c68e79`
- `docker-compose.c1.yml` — `d2d000b5b457`
- `docker-compose.p3.yml` — `5d0d5fb3052e`
- `docker-compose.p4.yml` — `ded27e1f852c`
- `docker-compose.p5.yml` — `f63d331e7ea4`
- `docs/FLASHSALE_IMPLEMENTATION_CHECKPOINTS.md` — `a0cdd6e85bc2`
- `docs/FLASHSALE_IMPLEMENTATION_v2.4.md` — `ef30218b08fa`
- `docs/FlashSale_Arsitektur_P1-P5_v2.3_Editable.drawio` — `039bfe940b5d`
- `docs/FlashSale_Implementation_v2.4_Editable.drawio` — `a9d5bf11e63b`
- `docs/P2_Arsitektur_Container_v1.2_Editable.drawio` — `b4c26d477269`
- `docs/P3_Arsitektur_Stress_Test_Autoscaling_v1.2_Editable.drawio` — `09b7c6984e36`
- `docs/P4_Arsitektur_Disaster_Recovery_v1.2_Editable.drawio` — `47ed87e7fe1e`
- `docs/P5_Arsitektur_File_Management_CDN_v1.2_Editable.drawio` — `03b973a0701f`
- `docs/implementation-review/C3_PERFORMANCE_AUTOSCALING_FINAL.md` — `a290e9af4209`
- `docs/implementation-review/C4_DISASTER_RECOVERY_FINAL.md` — `526c3393a8fb`
- `docs/implementation-review/C5_REGRESSION_VERIFICATION.md` — `2af310efcdcf`
- `docs/implementation-review/C6_FINAL_ACCEPTANCE.md` — `638898ab885a`
- `docs/implementation-review/CHANGE_SUMMARY.md` — `e01234923ce5`
- `docs/implementation-review/REMAINING_ISSUES.md` — `60a2ec200bde`
- `frontend/asset-manifest.sha256` — `d607111e1e6d`
- `infra/minio/Dockerfile` — `7cd3fea48371`
- `nginx/assets-cdn.conf` — `aa4405b2e9dd`
- `nginx/assets-direct.conf` — `93a48d49910b`
- `nginx/edge-disabled.conf` — `41070753831b`
- `nginx/edge-upstream.conf` — `5beecb472ed6`
- `scripts/audit-dr-archive.cjs` — `6656f8097365`
- `scripts/dr-ack-audit.cjs` — `f951d1174f2a`
- `scripts/dr-degradation.cjs` — `11bfaa0f2b09`
- `scripts/dr-fixture.cjs` — `91cfd10b1824`
- `scripts/p3-fixture.cjs` — `de0bae0f2137`
- `scripts/p5-fixture.cjs` — `2e3005ba2a41`
- `scripts/scale-backends.cjs` — `e74c121d047d`
- `scripts/scale-readers.cjs` — `c387095902f5`
- `scripts/scaling-scope.cjs` — `337a0884830e`
- `scripts/select-backup.cjs` — `af279930ab45`
- `scripts/topology-lock.cjs` — `0b345549b8d3`
- `tests/backend-drain.cjs` — `5ce484fa70c1`
- `tests/backup-selection.test.cjs` — `975bcb734118`
- `tests/catalog-wal.test.cjs` — `dcab8dde40be`
- `tests/checkout.test.cjs` — `f86c3091a7bb`
- `tests/dr-ack-audit.test.cjs` — `4acf7e2fc48d`
- `tests/dr-ack-live.cjs` — `a8a692ab66fc`
- `tests/dr-restored-ack.cjs` — `f1a0577156fb`
- `tests/e2e/lib/browser-fixture.js` — `ea9275bba57a`
- `tests/e2e/rebuild.test.cjs` — `687ede24e1b1`
- `tests/full-verify-cdn.cjs` — `095a87a9180d`
- `tests/full-verify-images.yml` — `7b1cbf369332`
- `tests/full-verify.ps1` — `eaa650cd1961`
- `tests/limited-stock.js` — `878f59d68781`
- `tests/load-fixture.sql` — `44c3a1535ed8`
- `tests/p2-smoke.ps1` — `2a990ff42a6c`
- `tests/p3-reader-live.cjs` — `d584792ec73c`
- `tests/p3-reader-loopback.yml` — `7dbb9757aa61`
- `tests/p4-ack-loopback.yml` — `980748268d0f`
- `tests/p4-cadence.ps1` — `15b576186093`
- `tests/p5-edge-smoke.cjs` — `b8eb614a6954`
- `tests/p5-ingress-policy.cjs` — `85434a881074`
- `tests/p5-ingress-policy.yml` — `41897d8bea5f`
- `tests/p5-ingress-stub.cjs` — `ca1c15e0f55c`
- `tests/p5-loopback.yml` — `d4aec7e7beba`
- `tests/p5-mixed-live.cjs` — `4aad531233f0`
- `tests/scale-backends.test.cjs` — `ddd9545af889`
- `tests/topology-lock.test.cjs` — `3bf49c264465`
- `tests/verify-rebuild.ps1` — `5d3e511bdacb`

## Removed paths


## Unchanged paths

- `backend/Dockerfile`
- `backend/package-lock.json`
- `backend/package.json`
- `backend/src/config/auth.js`
- `backend/src/config/rabbitmq.js`
- `backend/src/config/redis.js`
- `backend/src/lua/reserve_stock.lua`
- `backend/src/workers/orderWorker.js`
- `backend/src/workers/reconcile.js`
- `backend/src/workers/syncWorker.js`
- `frontend/monitor.css`
- `frontend/storefront-print.css`
- `scripts/seed-redis.js`
- `tests/e2e/fixtures/sample-k6-summary.json`
- `tests/e2e/lib/checks.js`
- `tests/e2e/lib/http.js`
- `tests/e2e/lib/ui.js`
- `tests/e2e/tiers/tier1-features.js`
- `tests/e2e/tiers/tier2-boundaries.js`
- `tests/e2e/tiers/tier3-pairwise.js`
- `tests/e2e/tiers/tier4-scenarios.js`

## Suggested acceptance wording

> C0 original-source file comparison: independently verified against both supplied archives using SHA-256 for the enumerated source/config/document subset. This is a static provenance comparison, not an execution test. Docker state, secret values, and database contents were excluded from this comparison.

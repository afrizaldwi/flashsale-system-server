# R2 command index

Execute from the repository root with Windows PowerShell, Node and k6. The recorded session used the Docker Desktop CLI from its per-user install. The wrappers are pinned to the new disposable IDs for this evidence set. A replay requires new project IDs, free loopback ports and an empty evidence directory. The existing run paths are retained as evidence.

| Scope | Command or record |
| --- | --- |
| R0 fixture creation and intake | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File <run-dir>/commands/core-fixture.ps1 Start` |
| R0 unit checks | `node --test tests/backup-selection.test.cjs tests/catalog-wal.test.cjs tests/checkout.test.cjs tests/dr-ack-audit.test.cjs tests/scale-backends.test.cjs tests/scale-catalog.test.cjs tests/topology-lock.test.cjs` |
| R0 runtime checks | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File <run-dir>/commands/baseline-live.ps1` |
| R1 stages | `node <run-dir>/commands/run-load.cjs historical-short`, then `diagnostic-first`, `diagnostic`, `network` |
| R2–R4 stages | `node <run-dir>/commands/run-load.cjs sql-plan`, then `F-smoke`, `ingress-candidate`, `inline-screen`, `inline-checks` |
| R5 CPU-only | `node tests/final-c3.cjs <docker.exe> fs-rebuild-r2-6e6d0be0-control-cpu-demo 18867 --cpu-demo` |
| R5 CPU repeat and separate live freezes | Set `R2_VERIFY_FREEZE=yes` for `node tests/final-c3.cjs <docker.exe> fs-rebuild-r2-6e6d0be0-repeat-cpu-demo 18868 --cpu-demo` |
| R6 sequential 60-second matrix | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File <run-dir>/commands/acceptance.ps1` |
| R7 P1–P5 fixtures and P3 replica comparison | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File <run-dir>/commands/regressions.ps1` |
| R8 k6 point reduction and table | `node <run-dir>/commands/analyze.cjs`, then `node <run-dir>/commands/report-acceptance.cjs` |
| R8 scoped cleanup | `powershell.exe -NoProfile -ExecutionPolicy Bypass -File <run-dir>/commands/core-fixture.ps1 Stop` |
| R8 fingerprint comparison | `powershell.exe -NoProfile -File <run-dir>/commands/verify-protection.ps1` under the same process execution-policy setup |

The old PowerShell load helper’s absolute-path attempt has its original error output in [the failed intake directory](../trials/r1-history-short/). The collector passes the original k6 script as an argument and explicitly logs the 3-second H warmup and reset. The stable raw artifacts are the per-run summaries, audits, provenance, samples, and the timeout/refusal traces. Batch exit 0 means the runner collected evidence. Individual k6 exit 99 indicates a failed k6 threshold and remains in the logs. The report evaluates application and database gates independently.

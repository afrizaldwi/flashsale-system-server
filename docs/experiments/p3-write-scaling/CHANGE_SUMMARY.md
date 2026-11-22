# Local change summary and reproduction

- Single-writer checkout retains its transaction, lock order, pool configuration and API responses. The checkout and server modules accept optional phase measurement. The experimental profile overlay samples bounded durations and outcomes without request fields, addresses or secrets.
- `docker-compose.p3-write-shards.yml` and `database/sharding/` define the separate coordinator and inventory owners. The migration installs one fixture identity per node, immutable decision state, durable SKU fences, per-owner quotas and branch markers. Existing production Compose definitions and schema remain the ordinary startup path.
- `backend/src/api/sharded-checkout.js`, `shard-sessions.js` and `shard-audit.js` implement the experimental protocol, pinned session ownership and cross-node audits. The public server activates them only in the scoped experimental mode. The browser, asset origin and application URLs use their existing routes.
- `tests/final-c3.cjs`, `tests/write-shard-checks.cjs` and the optional k6 cart profiles provide matched high-stock, hot-SKU and cross-shard tests, fault assertions and audited disposal. The historical k6 default cart remains two items with the same ID pattern. The new reporting scripts aggregate existing raw files and render comparison charts.

Run these commands from the project root in PowerShell with Docker Desktop and k6 available. Choose a unique Compose name and free loopback port for each command. Run fixtures sequentially.

```powershell
$dockerExe = (Get-Command docker -CommandType Application -ErrorAction SilentlyContinue).Source
if (!$dockerExe) { $dockerExe = 'C:\Users\afrizal\AppData\Local\Programs\DockerDesktop\resources\bin\docker.exe' }
$env:Path = (Split-Path -Parent $dockerExe) + ';' + $env:Path
$before = 'fs-write-' + (Get-Date -Format yyyyMMdd-HHmmss) + '-initial-a'
node tests/final-c3.cjs $dockerExe $before 18321 --write-a
$repeat = 'fs-write-' + (Get-Date -Format yyyyMMdd-HHmmss) + '-repeat-a'
node tests/final-c3.cjs $dockerExe $repeat 18321 --write-a-check
$sharded = 'fs-write-' + (Get-Date -Format yyyyMMdd-HHmmss) + '-faults-c'
node tests/final-c3.cjs $dockerExe $sharded 18321 --write-c
$outage = 'fs-write-' + (Get-Date -Format yyyyMMdd-HHmmss) + '-active-outage-c'
node tests/final-c3.cjs $dockerExe $outage 18321 --write-c-outage
foreach ($fixture in $before, $repeat, $sharded) { node tests/write-scaling-results.cjs "results/p3-write-scaling/$fixture" }
node tests/compare-write-scaling.cjs "results/p3-write-scaling/$before" "results/p3-write-scaling/$repeat" "results/p3-write-scaling/$sharded"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tests/plot-write-scaling.ps1 -Directory "results/p3-write-scaling/$sharded"
```

The fixture runner checks namespace and port before creation and verifies owned labels, volumes and attachments before `down --volumes`. k6 exit 99 records a failed performance gate while allowing the quiescent integrity audit and teardown to run. A failed protocol assertion stops the dependent trials and still runs scoped cleanup. The separate regression runner can use the existing checkout, DR and CDN test entry points. No official specifications or historical practicum reports were rewritten.

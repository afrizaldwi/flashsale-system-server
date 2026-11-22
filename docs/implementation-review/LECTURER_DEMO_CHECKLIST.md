# Lecturer demonstration checklist

Run from the project root in PowerShell with Docker Desktop running. Use [the storefront](http://127.0.0.1:8080) and [the monitoring dashboard](http://127.0.0.1:8080/monitor.html) for persistent demonstrations. The isolated drills have their own loopback ports, project names and disposable storage.

## 1. Confirm the persistent deployment

```powershell
$dockerDemo = 'C:\Users\afrizal\AppData\Local\Programs\DockerDesktop\resources\bin\docker.exe'
$env:Path = (Split-Path -Parent $dockerDemo) + ';' + $env:Path
$localDemo = @('compose','--env-file','.env.local','-p','flashsale-rebuild','-f','docker-compose.yml','-f','docker-compose.p3.yml','-f','docker-compose.p4.yml','-f','docker-compose.p5.yml')
& $dockerDemo @localDemo ps
Invoke-RestMethod 'http://127.0.0.1:8080/api/health'
Invoke-RestMethod 'http://127.0.0.1:8080/api/monitor/summary'
```

Expected output shows two healthy backends, a writable primary, a streaming `r1` and zero stock and order violations. Capture the service table and dashboard. If the project is stopped, start it with `& $dockerDemo @localDemo up -d --wait` using its existing environment and volumes. If the primary is unhealthy, show the saved evidence and diagnose the service using its logs.

## 2. Show the cart and simulated payment

Open the storefront, select a demo buyer, add two distinct products, open the cart and choose **Checkout**. Show the two items, seeded address, total and the three simulated payment choices. Select QRIS and capture the preview. For a non-destructive persistent demo, stop at the preview. Show the successful simulated payment and two-line invoice from the [isolated checkout evidence](../../results/p6/fs-rebuild-review-retained-20261121-054648-final-c1/invoice.png). The isolated browser run also proved the same-key retry after a lost checkout response.

```powershell
$env:BRAVE_BIN = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
$env:PERSISTENT_SMOKE_ONLY = 'yes'
$demoEvidence = 'results/p6/persistent-demo-' + (Get-Date -Format yyyyMMdd-HHmmss)
node tests/persistent-acceptance.cjs $dockerDemo $demoEvidence
```

Expected evidence includes matching image hashes, catalog reads through both backends, six identical existing-order replays, HTTP 409 for a conflicting key, HTTP 400 for an invalid two-item cart and unchanged database fingerprints. The browser captures the 320-pixel cart and payment preview. If a sale window has ended, use the saved preview and invoice or run a fresh disposable checkout fixture with its own seeded sale window.

```powershell
$checkoutProject = 'fs-rebuild-' + (Get-Date -Format yyyyMMdd-HHmmss) + '-final-c1'
& .\tests\verify-rebuild.ps1 -Project $checkoutProject -Docker $dockerDemo -Browser $env:BRAVE_BIN -Port 18286 -LimitedStock
```

Run this rehearsal by itself. Its expected result is three API tests, one browser checkout and retry test, and exactly 50 commits plus 450 legitimate sold-out responses from the 500-attempt fixture. Capture the two-line invoice and the inventory audit. [Recorded QRIS preview](../../results/p6/persistent-demo-20261121-074218/payment-preview.png)

## 3. Show independent CDN caching

```powershell
1..6 | ForEach-Object {
  curl.exe -sS -D - -o NUL 'http://127.0.0.1:8080/assets/product-images/phone-x-v1.webp' |
    Select-String 'HTTP/|X-Edge-Id|X-Cache-Status'
}
```

Capture HTTP 200, two edge identities and real cache headers. A warm live cache can return HIT immediately. Use the [recorded cold and warm responses](../../results/p6/persistent-demo-20261121-074218/events.ndjson) if the live request does not produce a MISS. The isolated origin recovery evidence covers EXPIRED, STALE, eviction and restore.

## 4. Explain backend scaling

```powershell
$cpuProject = 'fs-rebuild-' + (Get-Date -Format yyyyMMdd-HHmmss) + '-cpu-demo'
node tests/final-c3.cjs $dockerDemo $cpuProject 18295 --cpu-demo
Get-Content "results/p3/$cpuProject/controller.ndjson" |
  Select-String '"kind":"(scale_requested|containers_ready|routing_probe)"'
```

Allow several minutes for the policy cooldown and idle window. The fixture-only endpoint generates CPU work without querying PostgreSQL. Expected output is a 2→3 request and a passing three-backend routing probe, then a 3→2 request and a passing two-backend routing probe. The recorded requests followed 39.378 seconds of qualifying CPU load and 189.637 seconds of qualifying idle samples. Capture those requests, measured CPU and resource guard values, healthy routed identities, and the cleanup row with three zeros. For a short lecture slot or if the host guard inhibits scaling, use the saved logs. [Recorded controller](../../results/p3/fs-rebuild-20261121-075339-idle-cpu-demo/controller.ndjson) · [Fixture events](../../results/p3/fs-rebuild-20261121-075339-idle-cpu-demo/events.ndjson) · [Six-backend lifecycle and load results](C3_PERFORMANCE_AUTOSCALING_FINAL.md)

## 5. Present Meeting 4 disaster recovery

Briefly show DR-T01, the standby-promotion runbook from Meeting 1. Its isolated retest recovered in 12.821 s and verified all 42 acknowledged orders. Then show DR-T02, the forced-removal and restore drill required for Meeting 4.

```powershell
$promotionEvidence = 'results/p4/fs-rebuild-review-20261121-042653-dr-t01/incident.ndjson'
Get-Content $promotionEvidence |
  Select-String '"state":"(outage_probe|promotion_candidate|business_recovered|redundancy)"'
$drEvidence = 'results/p4/fs-rebuild-20261121-074000-demo-dr-t02'
Get-Content (Join-Path $drEvidence 'incident.ndjson') |
  Select-String '"state":"(injection|outage_probe|restore|business_recovered|redundancy|teardown)"'
Get-Content 'results/p4/demo-t02-archive-audit.json'
```

Capture the verified dump and different restore volume, outage and recovered HTTP statuses, RTO and recovery boundary, and order and stock audit. Present 19.030 s RTO and 8.924 s snapshot age alongside 175 of 303 missing acknowledgements. The earlier trial reported 27 of 42 missing. Reconciliation was not run. If time is short, present these artifacts. For a scheduled isolated repeat, use a fresh PowerShell session with Docker and k6 on PATH.

```powershell
$env:FIXTURE_PROJECT = 'fs-rebuild-' + (Get-Date -Format yyyyMMdd-HHmmss) + '-demo-dr-t02'
$env:FLASH_PORT = '18294'
$env:FLASH_PG_PASSWORD = [guid]::NewGuid().ToString('N')
$env:DR_VUS = '12'
$env:DR_DURATION_SECONDS = '90'
$env:DR_FIXTURE_CLEANUP = 'yes'
node scripts/dr-fixture.cjs t02
```

Use an unused port in 18000–18999 if 18294 is occupied. The recovery drill runner should exit 0 and report empty fixture scope. Its k6 process can exit 99 during the planned outage.

Show only public app views, test logs and project names in screenshots. Keep credentials, environment files and address details out of presentation material. [Final acceptance](C6_FINAL_ACCEPTANCE.md) · [Disaster recovery](C4_DISASTER_RECOVERY_FINAL.md)

param([Parameter(Mandatory)][ValidatePattern('^(fs-rebuild-[a-z0-9-]+|fs-cycle-[a-f0-9]{8})$')][string]$Project,
      [int]$Port = 18272)
$ErrorActionPreference = 'Stop'
$env:FLASH_PORT = "$Port"
$base = "http://127.0.0.1:$Port"
function DC {
    docker compose --env-file .env.example -p $Project @args
    if ($LASTEXITCODE) { throw "Compose failed: $args" }
}
function Assert-Result($Condition, $Message) {
    if (!$Condition) { throw $Message }
    Write-Output "PASS $Message"
}
function Role($Service) {
    DC exec -T $Service psql -XAt -U postgres -d flashsale_db -c 'SELECT pg_is_in_recovery()'
}
function CatalogSource($Prefix) {
    for ($i = 0; $i -lt 20; $i++) {
        try {
            $response = Invoke-WebRequest -UseBasicParsing "$base/api/products" -TimeoutSec 6
            if ("$($response.Headers['X-Read-From'])" -eq $Prefix) { return $true }
        } catch {}
        Start-Sleep -Milliseconds 500
    }
    return $false
}
$ids = @(DC ps -q)
Assert-Result ($ids.Count -eq 6) 'exactly six running containers'
foreach ($id in $ids) {
    $owner = (docker inspect -f '{{json .Config.Labels}}' $id | ConvertFrom-Json).'com.docker.compose.project'
    if ($owner -ne $Project) { throw 'unexpected fixture ownership' }
}
DC ps
Assert-Result ((Role 'db-primary') -eq 'f') 'primary writable role'
Assert-Result ((Role 'db-standby') -eq 't') 'R1 read-only role'
DC exec -T db-primary psql -XAt -U postgres -d flashsale_db -c 'SELECT application_name, state, sync_state, pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn) FROM pg_stat_replication'
Assert-Result (CatalogSource 'db-standby') 'catalog served by R1'
$backends = @(1..12 | ForEach-Object { (Invoke-WebRequest -UseBasicParsing "$base/api/live").Headers['X-Backend-Id'] } | Sort-Object -Unique)
Assert-Result ($backends.Count -eq 2) "two routed backend IDs $backends"
$backend = @(DC ps -q backend)[0]
try {
    docker stop $backend
    $healthy = $false
    for ($i = 0; $i -lt 10; $i++) {
        try { $healthy = (Invoke-WebRequest -UseBasicParsing "$base/api/live" -TimeoutSec 3).StatusCode -eq 200; if ($healthy) { break } } catch {}
        Start-Sleep -Milliseconds 600
    }
    Assert-Result $healthy 'surviving API routes after one backend stops'
} finally {
    docker start $backend | Out-Null
}
try {
    DC stop db-standby
    Assert-Result (CatalogSource 'primary-fallback') 'primary catalog fallback while R1 stopped'
} finally {
    DC start db-standby
}
Assert-Result (CatalogSource 'db-standby') 'catalog resumes R1'
$catalog = Invoke-RestMethod "$base/api/products"
Assert-Result ($catalog.Count -eq 8) 'eight original products'
$image = Invoke-WebRequest -UseBasicParsing "$base/assets/product-images/phone-x.webp"
Assert-Result ($image.StatusCode -eq 200 -and $image.Headers['X-Backend-Id']) 'Express image control'
$null = Invoke-RestMethod "$base/api/session/demo-login" -Method Post -Body '{"user_id":2}' -ContentType 'application/json' -SessionVariable buyerSession
$key = [guid]::NewGuid().ToString()
$body = '{"user_id":2,"payment_method":"E_WALLET","items":[{"product_id":5,"quantity":1},{"product_id":6,"quantity":1}]}'
$order = Invoke-RestMethod "$base/api/flashsale/checkout" -WebSession $buyerSession -Headers @{'Idempotency-Key'=$key} -Method Post -Body $body -ContentType 'application/json'
$old = DC ps -q db-primary
DC up -d --no-deps --force-recreate --wait db-primary
Assert-Result ((DC ps -q db-primary) -ne $old) 'primary container actually recreated'
$stored = Invoke-RestMethod "$base/api/flashsale/orders/$key" -WebSession $buyerSession
Assert-Result ($stored.order.id -eq $order.order.id -and $stored.order.items.Count -eq 2) 'persistent committed order after primary recreation'
Invoke-RestMethod "$base/api/stats" | ConvertTo-Json -Compress

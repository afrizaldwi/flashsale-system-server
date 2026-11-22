param(
    [Parameter(Mandatory)][ValidatePattern('^fs-rebuild-[a-z0-9-]+-final-c1$')][string]$Project,
    [Parameter(Mandatory)][string]$Docker,
    [string]$Browser,
    [switch]$DrainOnly,
    [switch]$AckAuditOnly,
    [switch]$LoadDiagnostics,
    [switch]$LimitedStock,
    [ValidateRange(18000,18999)][int]$Port = 18276
)
$ErrorActionPreference = 'Stop'
$env:Path = (Split-Path $Docker) + ';' + $env:Path

function Invoke-Engine([string[]]$Arguments) {
    $result = & $Docker @Arguments
    if ($LASTEXITCODE) { throw "Docker failed: $($Arguments[0])" }
    $result
}
$filter = "label=com.docker.compose.project=$Project"
if (@(Invoke-Engine @('ps','-aq','--filter',$filter)).Count -or
    @(Invoke-Engine @('volume','ls','-q','--filter',$filter)).Count -or
    @(Invoke-Engine @('network','ls','-q','--filter',$filter)).Count -or
    @(Invoke-Engine @('ps','-aq','--filter',"name=${Project}-")).Count -or
    @(Invoke-Engine @('volume','ls','-q','--filter',"name=${Project}_")).Count -or
    @(Invoke-Engine @('network','ls','-q','--filter',"name=${Project}_")).Count) {
    throw 'Fixture namespace already exists'
}
if (@($DrainOnly,$AckAuditOnly,$LoadDiagnostics,$LimitedStock | Where-Object { $_ }).Count -gt 1) { throw 'Choose one component check per fixture' }
if ((!$DrainOnly -and !$AckAuditOnly -and !$LoadDiagnostics -and !$LimitedStock -and !$Browser) -or
    ($Browser -and !(Test-Path -LiteralPath $Browser -PathType Leaf))) { throw 'Browser executable is missing' }
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,$Port)
try { $listener.Start() } finally { $listener.Stop() }
$dir = (New-Item -ItemType Directory -Path "results/p6/$Project").FullName
$env:SESSION_SYNTHETIC_BUYERS = 'yes'
$env:FIXTURE_PORT = "$Port"
$env:FIXTURE_PASSWORD = [guid]::NewGuid().ToString('N')
$env:FIXTURE_URL = "http://127.0.0.1:$Port"
$env:BRAVE_BIN = $Browser
$env:BROWSER_BACKEND_FIXTURE = 'yes'
$env:MOCK_BROWSER_FIXTURE = 'no'
$env:BROWSER_EVIDENCE_DIR = $dir
$env:CHECKOUT_DIAGNOSTICS = if ($LoadDiagnostics) { 'yes' } else { 'no' }
$compose = @('compose','--env-file','.env.example','-p',$Project,'-f','docker-compose.c1.yml')
function Invoke-Fixture([string[]]$Arguments) { Invoke-Engine ($compose + $Arguments) }

try {
    Invoke-Fixture @('config','--quiet')
    Invoke-Fixture @('up','-d','--build','--wait','backend')
    $count = @(Invoke-Engine @('ps','-aq','--filter',$filter)).Count
    if ($count -ne 3) { throw "Expected exactly three fixture containers, found $count" }
    "Fixture containers: $count"
    if ($DrainOnly) {
        node tests/backend-drain.cjs $Docker $Project
        if ($LASTEXITCODE) { throw 'Live drain verification failed' }
        return
    }
    if ($AckAuditOnly) {
        node tests/dr-ack-live.cjs $Docker $Project $dir
        if ($LASTEXITCODE) { throw 'Live ACK audit verification failed' }
        return
    }
    Invoke-Fixture @('exec','-T','db-primary','psql','-U','postgres','-d','flashsale_db','-v','ON_ERROR_STOP=1',
        '-c','UPDATE products SET initial_stock=1,stock=1 WHERE id=8')
    node --test tests/checkout.test.cjs | Tee-Object (Join-Path $dir 'checkout.tap')
    if ($LASTEXITCODE) { throw 'Live checkout regression failed' }
    if ($Browser) {
        node --test --test-force-exit tests/e2e/rebuild.test.cjs | Tee-Object (Join-Path $dir 'browser.tap')
        if ($LASTEXITCODE) { throw 'Live browser regression failed' }
    }
    if ($LoadDiagnostics) {
        Get-Content -Raw tests/load-fixture.sql | & $Docker @compose exec -T db-primary psql -X -v ON_ERROR_STOP=1 -U postgres -d flashsale_db
        if ($LASTEXITCODE) { throw 'Load fixture did not seed' }
        $env:BASE_URL = $env:FIXTURE_URL
        $env:READ_PERCENT = '10'
        $env:DURATION = '60s'
        $env:K6_NO_USAGE_REPORT = 'true'
        $k6 = (Get-Command k6 -CommandType Application).Source
        foreach ($tier in 100,500) {
            $env:VUS = "$tier"
            $summary = "results/p6/$Project/checkout-$tier.json"
            $start = [DateTime]::UtcNow.ToString('o')
            $trial = Start-Process -FilePath $k6 -ArgumentList @('run','--quiet','--log-output=none',"--summary-export=$summary",'tests/stress-test.js') -WindowStyle Hidden -PassThru -Wait -RedirectStandardOutput "$dir/checkout-$tier.txt" -RedirectStandardError "$dir/checkout-$tier.stderr.txt"
            if ($trial.ExitCode -notin 0,99 -or !(Test-Path -LiteralPath $summary -PathType Leaf)) { throw "Incomplete load trial $tier" }
            $end = [DateTime]::UtcNow.ToString('o')
            @{ vus=$tier; start=$start; end=$end; exit=$trial.ExitCode } | ConvertTo-Json -Compress | Add-Content -LiteralPath "$dir/load-trials.ndjson"
            Start-Sleep -Seconds 6
        }
        Invoke-Fixture @('logs','--no-color','--no-log-prefix','backend') |
            Where-Object { $_ -like '*"event":"checkout_db_diagnostics"*' } |
            Set-Content -LiteralPath "$dir/checkout-db-diagnostics.ndjson" -Encoding UTF8
        $audit = Invoke-RestMethod "$env:FIXTURE_URL/api/stats"
        $audit | ConvertTo-Json -Compress | Set-Content -LiteralPath "$dir/audit.json" -Encoding UTF8
        foreach ($field in 'negative_stock','stock_mismatches','duplicate_keys','invalid_orders') {
            if ([int]$audit.$field -ne 0) { throw "Inventory audit failed: $field" }
        }
        return
    }
    if ($LimitedStock) {
        Get-Content -Raw tests/load-fixture.sql | & $Docker @compose exec -T db-primary psql -X -v ON_ERROR_STOP=1 -U postgres -d flashsale_db
        if ($LASTEXITCODE) { throw 'Limited-stock fixture did not seed' }
        Invoke-Fixture @('exec','-T','db-primary','psql','-XqAt','-U','postgres','-d','flashsale_db','-v','ON_ERROR_STOP=1',
            '-c','UPDATE products SET initial_stock=initial_stock+50-stock,stock=50,max_per_user=1 WHERE id=4')
        $env:BASE_URL = $env:FIXTURE_URL
        $env:K6_NO_USAGE_REPORT = 'true'
        k6 run --quiet "--summary-export=results/p6/$Project/limited-stock.json" tests/limited-stock.js
        if ($LASTEXITCODE) { throw 'Limited-stock test failed' }
        $proof = Invoke-Fixture @('exec','-T','db-primary','psql','-XqAt','-U','postgres','-d','flashsale_db','-v','ON_ERROR_STOP=1',
            '-c','SELECT p.stock, sum(i.quantity), count(DISTINCT o.idempotency_key) FROM products p JOIN order_items i ON i.product_id=p.id JOIN orders o ON o.id=i.order_id WHERE p.id=4 AND o.user_id BETWEEN 1000 AND 1499 GROUP BY p.stock')
        $proof | Set-Content -LiteralPath (Join-Path $dir 'limited-stock-outcome.txt')
        if ($proof -ne '0|50|50') { throw 'Limited-stock writer inventory or order count differed' }
    }
    $audit = Invoke-RestMethod "$env:FIXTURE_URL/api/stats"
    $audit | ConvertTo-Json -Compress
    foreach ($field in 'negative_stock','stock_mismatches','duplicate_keys','invalid_orders') {
        if ([int]$audit.$field -ne 0) { throw "Inventory audit failed: $field" }
    }
} finally {
    $volume = "${Project}_c1-data"
    $owned = @(Invoke-Engine @('ps','-aq','--no-trunc','--filter',$filter))
    foreach ($found in @(Invoke-Engine @('volume','ls','-q','--filter',$filter))) {
        if ($found -cne $volume) { throw "Unexpected fixture volume: $found" }
        $attached = @(Invoke-Engine @('ps','-aq','--no-trunc','--filter',"volume=$found"))
        if (@($attached | Where-Object {$_ -cnotin $owned}).Count) { throw "Attachment outside fixture: $found" }
    }
    Invoke-Fixture @('down','--volumes') | Out-Null
    if (@(Invoke-Engine @('ps','-aq','--filter',$filter)).Count -or
        @(Invoke-Engine @('volume','ls','-q','--filter',$filter)).Count -or
        @(Invoke-Engine @('network','ls','-q','--filter',$filter)).Count) { throw 'Fixture teardown incomplete' }
    'Verified cleanup: zero fixture containers, volumes and networks'
}

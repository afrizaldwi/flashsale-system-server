param(
    [Parameter(Mandatory)][ValidatePattern('^fs-rebuild-[a-z0-9-]+-full$')][string]$Project,
    [Parameter(Mandatory)][string]$Docker,
    [string]$Browser,
    [switch]$P3RetestOnly,
    [ValidateRange(18000,18999)][int]$Port = 18279
)
$ErrorActionPreference = 'Stop'
if (!$P3RetestOnly -and (!$Browser -or !(Test-Path -LiteralPath $Browser -PathType Leaf))) {
    throw 'Chromium executable missing'
}
$env:Path = (Split-Path $Docker) + ';' + $env:Path
$env:COMPOSE_PROFILES = ''
$filter = "label=com.docker.compose.project=$Project"
function Engine([string[]]$Arguments) {
    $result = & $Docker @Arguments
    if ($LASTEXITCODE) { throw "Docker failed: $($Arguments[0]) ($LASTEXITCODE)" }
    $result
}
foreach ($object in 'container','volume','network') {
    if (@(Engine @($object,'ls','-q','--filter',$filter)).Count -or
        @(Engine @($object,'ls','-q','--filter',"name=^${Project}[-_]")).Count) {
        throw "Fixture $object namespace already exists"
    }
}
if (@(Engine @('ps','-aq','--filter',$filter)).Count -or @(Engine @('ps','-aq','--filter',"name=^${Project}-")).Count) {
    throw 'Stopped fixture container already exists'
}
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,$Port)
try { $listener.Start() } finally { $listener.Stop() }
if (!$P3RetestOnly) {
    foreach ($image in 'fs-rebuild-261120-7be2-p5-edge-minio:latest','fs-rebuild-261120-7be2-p5-edge-asset-admin:latest') {
        Engine @('image','inspect','--format','{{.Id}}',$image) | Out-Null
    }
}
$dir = (New-Item -ItemType Directory -Path "results/full/$Project").FullName
$env:FIXTURE_PROJECT = $Project
$env:FLASH_PORT = "$Port"
$env:FLASH_PG_PASSWORD = [guid]::NewGuid().ToString('N')
$env:FLASH_BACKEND_COUNT = '2'
$env:SESSION_SYNTHETIC_BUYERS = 'yes'
$env:CHECKOUT_DIAGNOSTICS = 'yes'
$env:FLASH_WRITER = 'db-primary'
$env:FLASH_R1_SOURCE = 'db-primary'
$env:FLASH_READERS = 'db-standby'
$env:K6_NO_USAGE_REPORT = 'true'
$env:FIXTURE_URL = "http://127.0.0.1:$Port"
$env:DR_FREEZE_FILE = Join-Path $dir 'dr-freeze'
$env:P3_FULL_MATRIX = 'yes'
$env:P3_RESILIENCE = 'yes'
$env:P3_RESET_BETWEEN_TRIALS = 'yes'

$base = @('compose','--env-file','.env.example','-p',$Project,'-f','docker-compose.yml')
$all = $base + @('-f','docker-compose.p3.yml')
$profiles = @('--profile','extra-readers')
$env:P3_FAILED_MATRIX_ONLY = 'no'
if ($P3RetestOnly) {
    $env:P3_FAILED_MATRIX_ONLY = 'yes'
    $env:SCALE_OUT_CPU = '75'
    $env:SCALE_BACKEND_MAX = '3'
    $env:SCALE_READER_MAX = '2'
    $env:SCALE_VM_HEADROOM = 'yes'
} else {
    $all += @('-f','docker-compose.p4.yml','-f','docker-compose.p5.yml','-f','tests/full-verify-images.yml')
    $profiles += @('--profile','asset-ops','--profile','backup','--profile','recovery')
    $env:FLASH_MINIO_USER = 'isolated-admin'
    $env:FLASH_MINIO_PASSWORD = [guid]::NewGuid().ToString('N')
    $env:FLASH_BACKUP_INTERVAL = '15'
    $env:FLASH_BACKUP_DIR = (New-Item -ItemType Directory -Path (Join-Path $dir 'synthetic-backups')).FullName
    $env:FLASH_ASSET_SNAPSHOTS = (New-Item -ItemType Directory -Path (Join-Path $dir 'asset-snapshots')).FullName
    $env:BRAVE_BIN = $Browser
    $env:BROWSER_BACKEND_FIXTURE = 'no'
    $env:MOCK_BROWSER_FIXTURE = 'no'
    $env:BROWSER_EVIDENCE_DIR = Join-Path $dir 'browser'
}
function Note([string]$Stage,[object]$Details) {
    $metadata = [ordered]@{ utc = [DateTime]::UtcNow.ToString('o'); stage = $Stage; details = $Details }
    $line = $metadata | ConvertTo-Json -Depth 8 -Compress
    Add-Content -LiteralPath (Join-Path $dir 'phases.ndjson') -Value $line
    $line
}
function Assert-OwnedVolumeScope {
    $keys = @('primary-data','standby-data','r2-data','r3-data','restored-data','redundant-data','minio-origin','edge-1-cache','edge-2-cache')
    $owned = @(Engine @('ps','-aq','--no-trunc','--filter',$filter))
    foreach ($name in @(Engine @('volume','ls','-q','--filter',$filter))) {
        $item = @((Engine @('volume','inspect',$name) | Out-String | ConvertFrom-Json))[0]
        $key = $item.Labels.'com.docker.compose.volume'
        if ($item.Labels.'com.docker.compose.project' -cne $Project -or $key -cnotin $keys -or $name -cne "${Project}_$key") {
            throw "Unexpected volume identity: $name"
        }
        if (@(Engine @('ps','-aq','--no-trunc','--filter',"volume=$name") | Where-Object {$_ -cnotin $owned}).Count) {
            throw "Fixture volume attached outside the run: $name"
        }
    }
}

try {
    Engine ($all + @('config','--quiet'))
    Engine ($base + @('up','-d','--build','--wait','nginx-ingress','db-standby'))
    $count = @(Engine @('ps','-q','--filter',$filter)).Count
    if ($count -ne 6) { throw "P2 requires six running containers, observed $count" }
    $health = Invoke-RestMethod "$env:FIXTURE_URL/api/health" -TimeoutSec 5
    if (!$health.writable) { throw 'P2 writer is not writable' }
    Engine ($base + @('ps')) | Set-Content -Encoding UTF8 (Join-Path $dir 'p2-ps.txt')
    Note 'p2_ready' @{ running = $count; writable = $health.writable }
    Get-Content -Raw tests/load-fixture.sql | & $Docker @base exec -T db-primary psql -X -v ON_ERROR_STOP=1 -U postgres -d flashsale_db
    if ($LASTEXITCODE) { throw 'Synthetic workload dataset did not seed' }
    $matrixCount = if ($P3RetestOnly) { 6 } else { 32 }
    Note 'p3_started' @{ matrixCount = $matrixCount; focusedRetest = [bool]$P3RetestOnly; output = "results/p3/$Project" }
    node scripts/p3-fixture.cjs | Tee-Object (Join-Path $dir 'p3-transcript.txt')
    $p3Exit = $LASTEXITCODE
    Note 'p3_finished' @{ exit = $p3Exit }

    $p5Exit = $browserExit = 0
    if (!$P3RetestOnly) {
        node tests/full-verify-cdn.cjs $Docker $Project $dir | Tee-Object (Join-Path $dir 'p5-transcript.txt')
        $p5Exit = $LASTEXITCODE
        Note 'p5_finished' @{ exit = $p5Exit }
        node --test --test-force-exit tests/e2e/rebuild.test.cjs | Tee-Object (Join-Path $dir 'browser.tap')
        $browserExit = $LASTEXITCODE
        Note 'browser_finished' @{ exit = $browserExit }
    }
    $audit = Invoke-RestMethod "$env:FIXTURE_URL/api/stats" -TimeoutSec 8
    Note 'final_audit' $audit
    foreach($field in 'negative_stock','stock_mismatches','duplicate_keys','invalid_orders'){
        if ([int]$audit.$field -ne 0) { throw "Final integrity failure: $field" }
    }
    if ($p3Exit -or $p5Exit -or $browserExit) { throw 'One or more full-topology checks failed' }
} finally {
    Assert-OwnedVolumeScope
    Engine ($all + $profiles + @('down','--volumes')) | Out-Null
    $leftContainers = @(Engine @('ps','-aq','--filter',$filter)).Count
    $leftVolumes = @(Engine @('volume','ls','-q','--filter',$filter)).Count
    $leftNetworks = @(Engine @('network','ls','-q','--filter',$filter)).Count
    Note 'teardown' @{ containers = $leftContainers; volumes = $leftVolumes; networks = $leftNetworks }
    if ($leftContainers -or $leftVolumes -or $leftNetworks) { throw 'Fixture teardown incomplete' }
}

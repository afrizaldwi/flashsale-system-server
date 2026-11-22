param([Parameter(Mandatory)][string]$Docker,
      [Parameter(Mandatory)][ValidatePattern('^fs-rebuild-[a-z0-9-]+-cadence$')][string]$Project,
      [switch]$AckCheck)
$ErrorActionPreference = 'Stop'

function Invoke-Engine([string[]]$Arguments) {
    $result = & $Docker @Arguments
    if ($LASTEXITCODE) { throw "Docker failed: $($Arguments -join ' ')" }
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

$path = (New-Item -ItemType Directory -Path "results/p4/$Project").FullName
$env:FLASH_BACKUP_DIR = $path
$env:FLASH_PG_PASSWORD = [guid]::NewGuid().ToString('N')
$env:FLASH_BACKUP_INTERVAL = '15'
$env:FLASH_WRITER = 'db-primary'
$compose = @('compose','--env-file','.env.example','-p',$Project,'-f','docker-compose.yml',
    '-f','docker-compose.p4.yml')
if ($AckCheck) {
    $env:FIXTURE_WRITER_PORT = '18432'
    $compose += @('-f','tests/p4-ack-loopback.yml')
}
$compose += @('--profile','backup','--profile','recovery')
function Invoke-Compose([string[]]$Arguments) { Invoke-Engine ($compose + $Arguments) }
function Invoke-Sql([string]$Service,[string]$Sql) {
    Invoke-Compose @('exec','-T',$Service,'psql','-XAt','-U','postgres','-d','flashsale_db','-v','ON_ERROR_STOP=1','-c',$Sql)
}
function Publish([int]$Number) {
    $deadline = [DateTime]::UtcNow.AddSeconds(55)
    do {
        $manifests = @(Get-ChildItem -LiteralPath $path -Filter '*.meta.json' -File | Sort-Object Name)
        if ($manifests.Count -ge $Number) { return $manifests[$Number - 1] }
        Start-Sleep -Milliseconds 500
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Scheduled backup $Number did not publish"
}
function Remove-Fixture {
    foreach($volume in @(Invoke-Engine @('volume','ls','-q','--filter',$filter))) {
        if($volume -cnotin @("${Project}_primary-data", "${Project}_restored-data")) { throw "Unexpected fixture volume: $volume" }
        $attached = @(Invoke-Engine @('ps','-aq','--no-trunc','--filter',"volume=$volume"))
        $owned = @(Invoke-Engine @('ps','-aq','--no-trunc','--filter',$filter))
        if(@($attached | Where-Object {$_ -cnotin $owned}).Count) { throw "Attachment outside fixture: $volume" }
    }
    Invoke-Compose @('down','--volumes') | Out-Null
    if (@(Invoke-Engine @('ps','-aq','--filter',$filter)).Count -or
        @(Invoke-Engine @('volume','ls','-q','--filter',$filter)).Count) { throw 'Fixture teardown incomplete' }
    'Verified cleanup: zero fixture containers and volumes'
}

$backendState = @{ process = $null }
function Start-AckBackend {
    Get-Content -Raw tests/load-fixture.sql | & $Docker @compose exec -T db-primary psql -XqAt -U postgres -d flashsale_db -v ON_ERROR_STOP=1
    if ($LASTEXITCODE) { throw 'Synthetic load dataset setup failed' }
    $env:BIND_HOST = '127.0.0.1'
    $env:PORT = '18278'
    $env:DATABASE_URL = ''
    $env:POSTGRES_HOST = '127.0.0.1'
    $env:POSTGRES_PORT = $env:FIXTURE_WRITER_PORT
    $env:POSTGRES_READ_HOSTS = ''
    $env:POSTGRES_USER = 'postgres'
    $env:POSTGRES_DB = 'flashsale_db'
    $env:POSTGRES_PASSWORD = $env:FLASH_PG_PASSWORD
    $env:BASE_URL = 'http://127.0.0.1:18278'
    $env:LEDGER = 'yes'
    $env:VUS = '2'
    $env:READ_PERCENT = '0'
    $env:DURATION = '3s'
    $env:K6_NO_USAGE_REPORT = 'true'
    $node = (Get-Command node -CommandType Application).Source
    $backendState.process = Start-Process -FilePath $node -ArgumentList 'backend/src/api/server.js' -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput (Join-Path $path 'backend.stdout') -RedirectStandardError (Join-Path $path 'backend.stderr')
    for ($i = 0; $i -lt 20 -and !$backendState.process.HasExited; $i++) {
        try {
            if ((Invoke-RestMethod ($env:BASE_URL + '/api/health') -TimeoutSec 2).writable) { return }
        } catch {}
        Start-Sleep -Milliseconds 250
    }
    throw 'Isolated host backend did not become writable'
}
function Capture-Acks([string]$Name) {
    $ledger = Join-Path $path ($Name + '.ndjson')
    & k6 run --quiet --log-format raw --console-output $ledger tests/stress-test.js
    if ($LASTEXITCODE -or !(Test-Path -LiteralPath $ledger)) { throw "Checkout ledgers failed: $Name" }
}
function Stop-AckBackend {
    $backend = $backendState.process
    if ($backend -and !$backend.HasExited) {
        $backend.Kill()
        $backend.WaitForExit()
    }
}

try {
    if ($AckCheck) {
        foreach ($port in 18432,18278) {
            $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,$port)
            try { $listener.Start() } finally { $listener.Stop() }
        }
    }
    Invoke-Compose @('up','-d','--no-deps','--wait','db-primary')
    $writer = Invoke-Sql 'db-primary' 'SELECT system_identifier FROM pg_control_system();'
    Invoke-Sql 'db-primary' "CREATE TABLE fixture_recovery_marker (value text); INSERT INTO fixture_recovery_marker VALUES ('first');"
    if ($AckCheck) { Start-AckBackend; Capture-Acks 'before-snapshot' }
    Invoke-Compose @('up','-d','--no-deps','db-backup')
    $running = @(Invoke-Engine @('ps','-q','--filter',$filter)).Count
    if ($running -ne 2) { throw "Expected two running fixture containers, found $running" }
    "Fixture containers during backup: $running"
    $first = Get-Content -Raw -LiteralPath (Publish 1).FullName | ConvertFrom-Json
    Invoke-Sql 'db-primary' "UPDATE fixture_recovery_marker SET value='second';"
    if ($AckCheck) { Capture-Acks 'after-snapshot'; Stop-AckBackend }
    $second = Get-Content -Raw -LiteralPath (Publish 2).FullName | ConvertFrom-Json
    $seconds = ([DateTimeOffset]::Parse($second.snapshotStart) - [DateTimeOffset]::Parse($first.snapshotStart)).TotalSeconds
    "Published $($first.id) and $($second.id); snapshot interval: $seconds s"
    if ($seconds -lt 14 -or $seconds -gt 30) { throw 'Scheduled snapshot interval outside fixture tolerance' }
    Invoke-Compose @('logs','--no-color','db-backup')
    Invoke-Compose @('stop','db-backup')
    $dump = Join-Path $path ($second.id + '.dump')
    $bytes = [IO.File]::ReadAllBytes($dump)
    $bytes[$bytes.Length-1] = $bytes[$bytes.Length-1] -bxor 1
    [IO.File]::WriteAllBytes($dump,$bytes)
    $selection = & node scripts/select-backup.cjs $path $writer
    if ($LASTEXITCODE) { throw 'No fallback found' }
    $selection
    $selected = $selection | ConvertFrom-Json
    if ($selected.manifest.id -ne $first.id -or $selected.rejected[0].reason -notmatch 'SHA-256 mismatch') {
        throw 'Selector did not reject the damaged newest snapshot and select the prior set'
    }
    Remove-Fixture
    Invoke-Compose @('up','-d','--no-deps','--wait','db-restored')
    Invoke-Compose @('exec','-T','db-restored','/bin/sh','/restore.sh',$selected.manifest.id)
    $restoredWriter = Invoke-Sql 'db-restored' 'SELECT system_identifier FROM pg_control_system();'
    $recovered = Invoke-Sql 'db-restored' "SELECT value || '|' || (SELECT count(*) FROM products) FROM fixture_recovery_marker;"
    if ($restoredWriter -eq $writer -or $recovered -cne 'first|8') { throw 'Fresh-volume recovery assertion failed' }
    "Fresh writer $restoredWriter restored marker and product count: $recovered"
    if ($AckCheck) {
        $query = & node -e "process.stdout.write(require('./scripts/dr-ack-audit.cjs').recoveredOrdersSql)"
        if ($LASTEXITCODE) { throw 'Cannot load recovery audit query' }
        $rows = @(Invoke-Sql 'db-restored' ($query -join "`n"))
        $restoredRows = Join-Path $path 'restored-order-rows.ndjson'
        [IO.File]::WriteAllLines($restoredRows,$rows,[Text.UTF8Encoding]::new($false))
        & node tests/dr-restored-ack.cjs (Join-Path $path 'before-snapshot.ndjson') `
            (Join-Path $path 'after-snapshot.ndjson') $restoredRows (Join-Path $path 'restored-ack-gap.json')
        if ($LASTEXITCODE) { throw 'The restored acknowledgments did not match the snapshot boundary' }
    }
} finally {
    Stop-AckBackend
    Remove-Fixture
}

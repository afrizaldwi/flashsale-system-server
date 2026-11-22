param([int[]]$Tiers=@(100,250,500,750,1000),[int]$Seconds=60,[int]$Repeats=2,[int]$ReadShare=10,[string]$Cart='standard',[switch]$ResetAfterWarmup)
$ErrorActionPreference='Stop'
$project=$env:COMPOSE_PROJECT_NAME
if($project -notmatch '^fs-cycle-[0-9a-f]{8}$'){throw 'Disposable project required'}
$db=docker ps -q --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.service=db-primary
$ingress=docker ps -q --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.service=nginx-ingress
if(!$db -or !$ingress){throw 'Fixture missing'}
$info=(docker inspect $db | ConvertFrom-Json)
$mount=@($info.Mounts | Where-Object Destination -eq '/var/lib/postgresql/data')
if($mount.Count -ne 1 -or $mount[0].Type -ne 'volume' -or $mount[0].Name -ne ($project+'_primary-data')){throw 'Unexpected database storage'}
$volume=(docker volume inspect $mount[0].Name | ConvertFrom-Json)
if($volume.Labels.'com.docker.compose.project' -ne $project -or $volume.Labels.'com.docker.compose.volume' -ne 'primary-data'){throw 'Unexpected database volume ownership'}
$attached=@(docker ps -aq --filter "volume=$($mount[0].Name)")
if($attached.Count -ne 1 -or $attached[0] -ne $db){throw 'Database volume is shared'}
$endpoint=docker port $ingress 80/tcp
if($endpoint -notmatch '^127\.0\.0\.1:\d+$'){throw 'Expected loopback ingress'}
if($env:CYCLE_DIRECT -eq 'yes'){
  $server=docker ps -q --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.service=backend | Select-Object -First 1
  $endpoint=docker port $server 3000/tcp
  if($endpoint -notmatch '^127\.0\.0\.1:\d+$'){throw 'Missing loopback backend binding'}
}
$env:BASE_URL="http://$endpoint"
$env:K6_NO_USAGE_REPORT='true'
$env:THINK_SECONDS='0'
$env:READ_PERCENT="$ReadShare"
$env:CART_PROFILE=$Cart
$dir=$env:CYCLE_RESULTS
if(!(Test-Path $dir)){throw 'Evidence directory required'}
foreach($tier in $Tiers){foreach($repeat in 1..$Repeats){
$tag="$tier-$Seconds-$ReadShare-$Cart-$repeat"
$summary="$dir/$tag.json"
$backendIds=@(docker ps -q --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.service=backend)
$backendInfo=(docker inspect $backendIds[0] | ConvertFrom-Json)
$policy=@($backendInfo.Config.Env | Where-Object {$_ -match "^(CHECKOUT_INLINE_RECEIPT|CHECKOUT_FIXTURE_POOL|CHECKOUT_PROFILE|CHECKOUT_DIAGNOSTICS|SESSION_SYNTHETIC_BUYERS)="})
$provenance=[ordered]@{project=$project;runtimePolicy=$policy;endpoint=$endpoint;backends=$backendIds;image=(docker inspect -f '{{.Image}}' $backendIds[0]);k6=(k6 version);loadSHA256=(Get-FileHash tests/stress-test.js).Hash;seedSHA256=(Get-FileHash tests/load-fixture.sql).Hash;vus=$tier;seconds=$Seconds;readPercent=$ReadShare;cart=$Cart;repeat=$repeat;warmup='10 VUs, 3s';thinkSeconds=0;workloadSeed=$env:WORKLOAD_SEED;resetAfterWarmup=[bool]$ResetAfterWarmup}
if(Test-Path $summary){throw 'Existing evidence'}
$provenance | ConvertTo-Json | Out-File -Encoding utf8 "$dir/$tag-provenance.json"
$seed="BEGIN; TRUNCATE orders,order_items RESTART IDENTITY; UPDATE products SET initial_stock=500000,stock=500000; COMMIT;"
$seed | docker exec -i $db psql -v ON_ERROR_STOP=1 -U postgres -d flashsale_db | Out-Null
if($LASTEXITCODE){throw 'Reset failed'}
Get-Content -Raw tests/load-fixture.sql | docker exec -i $db psql -v ON_ERROR_STOP=1 -U postgres -d flashsale_db | Out-Null
if($LASTEXITCODE){throw 'Seed failed'}
$env:VUS='10'
$env:DURATION='3s'
k6 run --quiet --log-output=none tests/stress-test.js > "$dir/$tag-warmup.txt"
if($ResetAfterWarmup){
$seed | docker exec -i $db psql -v ON_ERROR_STOP=1 -U postgres -d flashsale_db | Out-Null
if($LASTEXITCODE){throw 'Measurement-boundary reset failed'}
}
docker exec $db psql -X --csv -U postgres -d flashsale_db -c "SELECT min(stock) AS smallest_stock,max(stock) AS largest_stock,(SELECT count(*) FROM orders) AS existing_orders FROM products" > "$dir/$tag-start.csv"
$env:VUS="$tier"
$env:DURATION="${Seconds}s"
$start=(Get-Date).ToUniversalTime().ToString('o')
$job=Start-Process k6 -WindowStyle Hidden -ArgumentList @('run','--quiet','--log-output=none','--summary-export',$summary,'tests/stress-test.js') -RedirectStandardOutput "$dir/$tag.txt" -RedirectStandardError "$dir/$tag-errors.txt" -PassThru
while(!$job.HasExited){
$stamp=(Get-Date).ToUniversalTime().ToString('o')
$mem=(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory
"$stamp hostFreeKB=$mem k6RSS=$($job.WorkingSet64) k6CPUSeconds=$($job.TotalProcessorTime.TotalSeconds)" >> "$dir/$tag-host.txt"
if($mem -lt 524288){$job.Kill();throw 'Host free memory under 512 MiB'}
docker stats --no-stream --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}} {{.BlockIO}}' $(docker ps -q --filter "label=com.docker.compose.project=$project") >> "$dir/$tag-host.txt"
docker exec $db psql -XAt -U postgres -d flashsale_db -c 'SELECT now(),state,wait_event_type,wait_event,count(*) FROM pg_stat_activity GROUP BY 1,2,3,4;' >> "$dir/$tag-host.txt"
docker exec $ingress wget -qO- http://127.0.0.1:8091/status >> "$dir/$tag-host.txt"
docker exec $db psql -XAt -U postgres -d flashsale_db -c 'SELECT now(),wal_bytes FROM pg_stat_wal; SELECT application_name,write_lag,flush_lag,replay_lag FROM pg_stat_replication;' >> "$dir/$tag-host.txt"
Start-Sleep -Seconds 2
$job.Refresh()
}
$ErrorActionPreference="Continue"
foreach($backend in @(docker ps -q --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.service=backend)){
docker logs --since $start $backend 2>$null | Where-Object {$_ -match 'checkout_db_diagnostics|checkout_profile'} | Out-File -Width 100000 "$dir/$tag-$backend-pool.txt"
}
$ErrorActionPreference="Continue"
docker logs --since $start $ingress 2>$null | Where-Object {$_ -like 'upstream_sample *'} | Out-File "$dir/$tag-upstream.txt"
$ErrorActionPreference="Stop"
Get-Content -Raw database/audit.sql | docker exec -i $db psql -X --csv -U postgres -d flashsale_db > "$dir/$tag-audit.csv"
$audit=Import-Csv "$dir/$tag-audit.csv"
if(!$audit -or $audit.negative_stock -ne '0' -or $audit.stock_mismatches -ne '0' -or $audit.duplicate_keys -ne '0' -or $audit.invalid_orders -ne '0'){throw 'Post-load integrity gate failed'}
$expected=if($Cart -eq 'hot'){'ARRAY[1]'}elseif($Cart -eq 'balanced'){'ARRAY[1+mod(o.user_id-1000,8)]'}else{'ARRAY(SELECT n FROM unnest(ARRAY[1+mod(o.user_id-1000,8),1+mod(o.user_id-997,8)]) n ORDER BY n)'}
$cartAudit="SELECT count(*) FROM orders o WHERE o.payment_simulation IS DISTINCT FROM 'SIMULATED_PAID' OR o.payment_method <> 'QRIS' OR ARRAY(SELECT i.product_id FROM order_items i WHERE i.order_id=o.id ORDER BY i.product_id) IS DISTINCT FROM $expected OR EXISTS(SELECT 1 FROM order_items i JOIN products p ON p.id=i.product_id WHERE i.order_id=o.id AND (i.quantity <> 1 OR i.unit_price <> p.price))"
$badCarts=docker exec $db psql -XAt -v ON_ERROR_STOP=1 -U postgres -d flashsale_db -c $cartAudit
"canonical_cart_mismatches=$badCarts" > "$dir/$tag-carts.txt"
if($badCarts -ne '0'){throw 'Canonical cart audit failed'}
Get-Content "$dir/$tag-audit.csv"
if(!(Test-Path $summary)){throw 'Missing k6 summary'}
}}

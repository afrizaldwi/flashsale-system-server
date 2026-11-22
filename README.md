# TEDUH Flash Sale E-Commerce

TEDUH is a same-origin demo store on a single Docker Desktop host. The original eight products and visual assets are preserved. Buyers select a seeded identity and a simulated payment method. PostgreSQL commits each selected cart as one order and snapshots the delivery address and unit prices.

## Resume the local Windows deployment

The configured `flashsale-rebuild` project uses `.env.local` and the four Compose files below. Keep that file and use the same project name so the stack can reopen its PostgreSQL and MinIO volumes.

```powershell
$localStack = @(
    'compose', '--env-file', '.env.local', '-p', 'flashsale-rebuild',
    '-f', 'docker-compose.yml', '-f', 'docker-compose.p3.yml',
    '-f', 'docker-compose.p4.yml', '-f', 'docker-compose.p5.yml'
)
docker @localStack ps
docker @localStack up -d --wait
```

Open the [storefront](http://127.0.0.1:8080) or [monitoring dashboard](http://127.0.0.1:8080/monitor.html). The seeded sale window starts when the database is first initialized and expires 24 hours after that initialization. Use `docker @localStack stop` to pause the stack and keep its data. Asset upload is required once for a fresh MinIO volume.

## Create a separate Windows deployment

For a separate deployment, choose an unused project name and loopback port. Make a new copy of the sample environment and set its passwords and port before running Compose.

```powershell
New-Item -ItemType Directory -Path .fixture -Force | Out-Null
Copy-Item .env.example .fixture/flashsale-other.env
# Set the passwords and a free FLASH_PORT in .fixture/flashsale-other.env before starting.
docker compose --env-file .fixture/flashsale-other.env -p flashsale-other config --quiet
docker compose --env-file .fixture/flashsale-other.env -p flashsale-other up -d --build --wait
```

Open the selected loopback port for the store and append `/monitor.html` for transaction and catalog telemetry. P2 starts ingress, two Express backends, the writer and R1. Express serves the versioned WebP assets through ingress. PostgreSQL and Express ports remain internal.

### Optional layers

Keep the project name and environment file paired when applying these overlays. The examples use the persistent deployment's `.env.local`.

- **P3** uses `docker-compose.p3.yml`. R1 is permanent. R2/R3 use their own volumes and physical base backups. The test runner measures one, two and three eligible standbys. `scripts/scale-backends.cjs` and `scripts/scale-readers.cjs` run outside ingress. The reader controller also supports proactive prewarming with a positional target of 1–3. Reader membership changes recreate backend pools, which can cause a brief routing disruption.
- **P4** uses `docker-compose.p4.yml`. Set `FLASH_BACKUP_DIR` to a dedicated new host folder outside database volumes. Start the scheduler with `docker compose --env-file .env.local -f docker-compose.yml -f docker-compose.p4.yml up -d db-backup`. The completion marker is published after the dump and SHA-256 sidecar. Keep multiple complete sets. Run node scripts/select-backup.cjs <backup-directory> <source-system-identifier> to select the most recent complete matching set. It skips invalid sets and prints the selected ID and checksum. The fresh-volume restore still checks the archive with pg_restore. Shared-folder retention is manual. The default 15-second cadence and asynchronous WAL do not guarantee RPO.
- **P5** uses `docker-compose.p5.yml`. Start it together with the base file. Then run the asset upload job using the same Compose file list. P5 builds pinned upstream MinIO and mc releases from source. Build the asset-admin image before the first upload. The admin container verifies stored bytes against the local manifest.

```powershell
docker compose --env-file .env.local -f docker-compose.yml -f docker-compose.p5.yml up -d --build --wait
docker compose --env-file .env.local -f docker-compose.yml -f docker-compose.p5.yml build asset-admin
docker compose --env-file .env.local -f docker-compose.yml -f docker-compose.p5.yml run --rm asset-admin upload
```

For a combined deployment use the same explicit Compose project and the ordered files `docker-compose.yml`, `docker-compose.p3.yml`, `docker-compose.p4.yml`, `docker-compose.p5.yml`. Supply both host directories and all credentials. Extra readers, recovery and backup services are opt-in. The CDN has one MinIO origin and two independent Nginx caches. Both-edge loss causes an asset outage. Asset snapshots use the admin job's `snapshot <label>` and `restore <label> recovery-<bucket>`; PostgreSQL dumps cover database content only.

## API

| Route | Contract |
|---|---|
| GET /api/products | Product array served by an eligible reader, with primary fallback and source/lag headers |
| GET /api/users | Three seeded demo users and read-only addresses |
| POST /api/flashsale/checkout | UUID v4 Idempotency-Key and JSON with numeric user_id, payment_method and items as product_id/quantity pairs |
| GET /api/flashsale/orders?user_id=1 | Latest 100 orders from the writer, each with its items |
| GET /api/flashsale/orders/:idempotencyKey | One committed order with all items |
| GET /api/health | Writable PostgreSQL and atomic schema readiness |
| GET /api/live and /api/ready | Express process routing |
| GET /api/stats and /api/monitor/summary | Authoritative conservation audit and streaming-replication status |

Checkout accepts 1–8 distinct products and quantities of 1–100 per line. It returns 201 on the first commit and 200 with the same order on an equivalent retry. HTTP 409 covers conflicting key reuse, insufficient stock, sale windows and per-user limits. Retain the prior key and payload if the outcome is uncertain. Money fields are decimal strings calculated by PostgreSQL. The customer journey requires no login or card details.

## Tests and evidence

Use a unique fixture project and unused loopback port for all mutating tests. Prerequisites are Docker Desktop, Node.js 24, k6 and a Chromium executable for browser checks.

The five-container smoke and the full P3, P4, and P5 harnesses use their respective multi-container topologies. The component fixtures in the last three rows fit a two-container limit.

| Verification | Entry point |
|---|---|
| Checkout unit and fixture API | `node --test tests/checkout.test.cjs`, with FIXTURE_URL set only for a fresh documented C1 fixture |
| Browser | `node tests/e2e/run-e2e.js --base-url=http://127.0.0.1:18272`, with BRAVE_BIN set to Chrome, Brave or Edge |
| Five-container smoke | `tests/p2-smoke.ps1 -Project <owned-project> -Port 18272` from a PowerShell process allowed to run local scripts |
| P3 workloads and controller | `node scripts/p3-fixture.cjs` with FIXTURE_PROJECT and FLASH_PORT and the synthetic data from tests/load-fixture.sql |
| P3 read freshness, two containers | `node tests/p3-reader-live.cjs <docker.exe> <new-fixture-ending-in-reader>`. The host API uses loopback ports 18277, 18432 and 18433. |
| P4 promotion and restore | `node scripts/dr-fixture.cjs t01` and `node scripts/dr-fixture.cjs t02` with distinct new projects ending in -dr-t01 and -dr-t02 |
| P5 direct/edge and failure matrix | `node scripts/p5-fixture.cjs` with a fresh project ending in -p5, unique loopback port and synthetic credentials |
| Combined runtime and evidence | `tests/full-verify.ps1 -Project <new-fixture-ending-in-full> -Docker <docker.exe> -Browser <chromium.exe> -Port <unused-loopback-port>`. The run starts five core services, extends to eight for CDN and uses one-shot asset and backup jobs. It reuses the local image tags declared in `tests/full-verify-images.yml`. |
| P4 cadence and fallback, two containers | `tests/p4-cadence.ps1 -Docker <docker.exe> -Project <new-fixture-ending-in-cadence>` |
| P5 origin and individual edges, two containers | Build `minio` and `asset-admin` sequentially for the new project, then run `node tests/p5-edge-smoke.cjs <docker.exe> <new-fixture-ending-in-p5-edge> <loopback-port>`. The tool runs both edges in separate phases. |
| Live checkout and browser regression, two containers | `tests/verify-rebuild.ps1 -Project <new-fixture-ending-in-final-c1> -Docker <docker.exe> -Browser <chromium.exe>` |

Run `node scripts/p3-fixture.cjs --matrix-plan` to inspect the 32 planned workload trials without contacting Docker. `P3_FULL_MATRIX=yes` enables those fixed and automatic load pairs on the full P3 topology. To benchmark the P5 component fixture, pass its fourth argument as the existing backend image built by the live checkout fixture. The control runs one Express instance, then the CDN arm runs one edge with MinIO after Express has been removed.

If the image tags listed in `tests/full-verify-images.yml` already exist locally, set `P5_REUSE_FIXTURE_IMAGES=yes` for the two-container P5 test to reuse them.

The combined harness adds two 100-VU P3 resilience trials. It stops and restarts one verified backend in the first trial, then the verified R1 standby in the second. It records route sources and checkout outcomes during each outage. `node scripts/p3-fixture.cjs --resilience-plan` prints the trial parameters without contacting Docker.

The combined harness also pairs two 90-second, 1,000-VU catalog-heavy reader trials. The reactive arm starts with R1 and uses the default controller thresholds. The proactive arm prewarms R2 before applying the same workload. `node scripts/p3-fixture.cjs --reader-plan` prints the configuration without contacting Docker.

For a focused P3 retest, add `-P3RetestOnly` to `tests/full-verify.ps1`. It starts the five core containers, runs the six failed cells from the recorded full matrix and the reader and fault scenarios, audits stock, and tears down the isolated project. This mode allows one extra backend during backend tests or one extra reader during reader tests. It skips CDN, backup, and browser jobs. `node scripts/p3-fixture.cjs --retest-plan` prints the selected cases without contacting Docker.

The combined harness resets synthetic purchase history and stock before each core matrix trial and reader comparison arm. It checks the disposable writer and seeded dataset before the reset.

For the configured persistent deployment, `node scripts/scale-backends.cjs --local` targets `flashsale-rebuild` on loopback port 8080 and requires its existing `.env.local`, Compose service labels and workspace path. Set `SCALE_DRY_RUN=yes` to observe the decision without changing containers. Local mode measures Docker VM CPU and available memory for headroom and retains the 75% sustained CPU trigger, PostgreSQL guardrails and cooldowns.

`node scripts/scale-readers.cjs --local` samples that same deployment in read-only mode. It reports configured readers, backend count, catalog latency, standby resource use and Docker-side writer disk headroom. The positional 1–3 target applies to isolated reader fixtures.

Add `-AckCheck` to the two-container cadence fixture to compare checkout receipts captured before and after the selected snapshot against a fresh restore. This requires k6 and the locally installed backend dependencies. The temporary Express process and PostgreSQL fixture ports bind only to loopback.

Set `DR_FIXTURE_CLEANUP=yes` for the isolated T01/T02 runner to remove its own containers, named test volumes and networks after the drill. It retains its host-side ledger, backup triplet and incident log. [Post-implementation acceptance reports](docs/implementation-review/C6_FINAL_ACCEPTANCE.md)

Recovery and replica changes from this workspace share a lock at `.fixture/topology/<project>`. The controllers suspend while it is held. A forced process termination can leave a stale lock. Verify that the operation and its Docker actions have ended before clearing that project's lock.

Use `-LoadDiagnostics` with the two-container `tests/verify-rebuild.ps1` fixture to run the 100- and 500-VU checkout-heavy trials. It enables `CHECKOUT_DIAGNOSTICS` to log aggregated writer-pool counts and failure categories every five seconds. The diagnostics default to off.

For the concurrent checkout and CDN component comparison, pass `--mixed <PostgreSQL-bin-directory>` after the port to `tests/p5-edge-smoke.cjs`. It uses the installed Windows PostgreSQL binaries with temporary loopback-only data in the fixture evidence directory. Express also runs on the host, leaving the two Docker slots for MinIO and one Nginx edge.

The fixture scripts use `.env.example` plus explicit environment variables for disposable credentials. C1 integration expects product 8 to start with one unit in its fresh fixture. Archived tier cases describe the former queue/payment contract. The acceptance reports record which scenarios ran and which gates remain open. Start with [the final acceptance matrix](results/checkpoints/FINAL_ACCEPTANCE.md) and [the checkpoint plan](docs/FLASHSALE_IMPLEMENTATION_CHECKPOINTS.md).

See [the schema migration boundary](database/migration/README.md) before considering an existing database. The laptop, writer and Nginx ingress remain shared failure domains. All payment confirmations are simulated.

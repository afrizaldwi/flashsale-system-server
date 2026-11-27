# 03 — Docker multi-site topology
## Target service inventory
Default **three** active shard groups (`A`, `B`, `C`), configurable `N` (minimum 2, initial local cap 4). Use Docker Compose labels `teduh.site=jakarta|surabaya|recovery` and `teduh.shard=<id>` (for shard-scoped DB/Pgpool services) plus exact project identity `teduh-multisite` (and unique `teduh-ms-<runid>` for destructive fixtures); all named volumes scoped to project. Separate site app/data/asset networks (`j-app`, `j-data`, `j-assets`, `s-app`, `s-data`, `s-assets`), controlled cross-site replication (`xsite-db`, `xsite-session`, `xsite-assets`) and recovery/ingress networks (`global-ingress`, `recovery-net`); global router joins `global-ingress` only, not DB. Cross-site DB links are explicit; do not isolate a site so thoroughly that replication cannot function normally. Site outage disables ALL site-labeled workloads, not only its database. Recovery zone never mounted into site volumes as sole backup source.

| Service | Jakarta | Surabaya | Recovery |
|---|---|---|---|
| global router | — | — | `global-router` Nginx (loopback published port) |
| site ingress | `ingress-j` | `ingress-s` | — |
| stateless backends | `backend-j` (2 initially, scale 1–6) | `backend-s` (2 initially, scale 1–6) | — |
| Shard A group | `pg-a-j` (primary) | `pg-a-s` (sync standby) | — |
| Shard B group | `pg-b-j` (sync standby) | `pg-b-s` (primary) | — |
| Shard C group | `pg-c-j` (primary) | `pg-c-s` (sync standby) | — |
| Dynamic Shard `d+` | standby or primary (balanced) | primary or standby (balanced) | — |
| Pgpool-II | `pool-a-j`, `pool-b-j`, `pool-c-j` (+dynamic) | `pool-a-s`, `pool-b-s`, `pool-c-s` (+dynamic) | — |
| Redis session | `redis-session-j` (primary/replica) | `redis-session-s` (replica/primary) | — |
| Sentinel | `redis-sentinel-j` | `redis-sentinel-s` | `redis-sentinel-r` |
| Redis catalog | `redis-cache-j` | `redis-cache-s` | — |
| asset origin | `minio-j` | `minio-s` | verified independent snapshots |
| CDN edge | `edge-j` | `edge-s` | — |
| ownership / DR control | read-only manifest mirror | read-only manifest mirror | durable versioned manifest + coordinator/controllers |
| backups and WAL | archive source | archive source | `recovery-backup` + host recovery dir |
| load generator / monitor | not site-owned | not site-owned | separate test client/host process (`k6`) |

Default 3-shard long-running container count: `global-router` (1) + `redis-sentinel-r` (1) + `recovery-backup` (1) + 2×(`ingress` + 2×`backend` + `redis-session` + `redis-sentinel` + `redis-cache` + `edge` + `minio`) (16) + 3×(`pg-*-j` + `pg-*-s` + `pool-*-j` + `pool-*-s`) (12) = **31 containers** (35 containers at 4 shards). All 6 Pgpool instances (2N generally) are required so both sites reach every shard primary/standby via their local Pgpool; as-built `infra/pgpool/entrypoint.sh` sets `port = 5432`, `process_management_mode = dynamic`, `num_init_children = 64` (`min_spare_children = 12`, `max_spare_children = 24`), `max_pool = 2` (hard process ceiling under extreme per-backend `3×N` pool fan-in documented in [10_ONE_MILLION_CAPACITY_MODEL.md](10_ONE_MILLION_CAPACITY_MODEL.md)), while PostgreSQL sets `max_connections = 150`. Recovery/global router are shared single points in this local profile; test restart and document their limitations rather than claim no SPOF. No actual physical independence.

## Suggested Compose layout
`docker-compose.yml` is the promoted default Revision 2 multi-site topology (`Cand 4a`, `N=3`) paired with dynamically generated `docker-compose.shards.generated.yml` (rendered from `infra/multisite/topology-manifest.json` by `scripts/multisite/topology-generator.cjs`). Provide one unambiguous documented wrapper (`scripts/multisite/stack.cjs` / `docker compose -p teduh-multisite -f docker-compose.yml -f docker-compose.shards.generated.yml ...`) that validates with `docker compose config --quiet` and enumerates exact service/volume labels. Never use original persistent project (`rapid-mind`, `manajemen-kost`) or volumes for destructive tests. Distinct env file, port, project label, seed and storage root; no real secrets in committed evidence. Existing historical manifests (`docker-compose.p3.yml`, `p4.yml`, `p5.yml`, `p3-write-shards.yml`) are retained as historical evidence under `docs/` or explicitly marked non-default.

## Measured resource envelope (verified C0/Z0 preflight: 12 vCPU, 15.48 GiB Docker RAM, 21.34 GiB VHDX, 36.67 GiB C: free)
As-built per-container memory limits for default `N=3` (`31` long-running containers) within `15.48 GiB` Docker VM RAM:
- PostgreSQL 16 (`pg-*-*`): `448 MiB` limit (`6×448 = 2,688 MiB` at `N=3`; `8×448 = 3,584 MiB` at `N=4`; raised from initial `384 MiB` draft during R1/Cand 4a)
- Pgpool-II 4.6 (`pool-*-*`): `128 MiB` limit (`6×128 = 768 MiB` at `N=3`; `8×128 = 1,024 MiB` at `N=4`; `memory_cache_enabled = off`)
- Express backend (`backend-j`/`s`): `192 MiB` limit (`4×192 = 768 MiB` initially; up to `12×192 = 2,304 MiB` at `6+6` max scale)
- MinIO (`minio-j`/`s`): `256 MiB` limit each (`512 MiB` total)
- Redis session/cache (`redis-*`): `64 MiB` limit each (`4×64 = 256 MiB`), Sentinels: `32 MiB` each (`3×32 = 96 MiB`), total `352 MiB`
- Nginx (`global-router`, `ingress-j`, `ingress-s` `96 MiB` each; `edge-j`, `edge-s` `64 MiB` each): `416 MiB` total
- `recovery-backup`: `128 MiB` limit
Total as-built limit envelope: **`5,632 MiB` (`5.50 GiB`) at `N=3`** (`35.5%` of `15.48 GiB`) and **`6,656 MiB` (`6.50 GiB`) at `N=4`** (`42.0%` of `15.48 GiB`), leaving ~`8.8–9.9 GiB` headroom for Linux page cache, `k6` generator, backend scaling, and OS overhead. Pin verified base images sharing layers (`postgres:16-alpine`, `redis:7-alpine`, `nginx:1.28-alpine`, `node:20-alpine`, `alpine:3.22`) to keep total image footprint well within available Docker VHDX space. Platform support: Windows 11 Docker Desktop WSL2; maintain portable Compose and scripts with relative paths.

## Routing / networking and failure injection
Global router uses site health and safe upstream selection. Site ingress routes local backend and edge; can use alternate edge for assets. Avoid proxy retry of non-idempotent POST unless exact same idempotency semantics; prefer explicit client retry with original key. Distinguish readiness for route selection vs write availability for specific shard. Router and Pgpool must not automatically promote DB on ambiguous connectivity failure. Inject faults by exact project + site labels, show dry-run target list, deny any protected container/volume, validate before/after with independent inventory. Stop, network isolate, forced removal and volume destruction are distinct scenarios. Control zone retains recovery storage during site fault. Network isolation cannot itself prove fencing: require actual process stop/verified network write exclusion with recovery controller evidence.

# Panduan Mode 2-Host (Ambassador `alpine/socat`)

Konfigurasi ini memisahkan `Site J` (Mesin 1) dan `Site S + global-router + Zona Recovery` (Mesin 2) tanpa mengubah kode Backend, Nginx, Pgpool, maupun PostgreSQL, serta **tidak mengganggu** setup 1-laptop (`docker-compose.yml`).

## 1. Persiapan Awal (Mesin 1 & Mesin 2)
1. Pastikan kedua mesin berada di jaringan Wi-Fi/LAN yang sama.
2. Pastikan isi `infra/multisite/two-host/.env.2host` sesuai IP LAN masing-masing (`ipconfig`):
   - `MESIN_1_IP=192.168.18.14` (Laptop Lenovo LOQ / Site J)
   - `MESIN_2_IP=192.168.18.23` (PC Win 10 / Laptop Teman / Site S + global-router)
3. Pastikan `.env.multisite.local` ada di kedua mesin dengan password/secret yang **identik**.
4. Jalankan `infra/multisite/two-host/open-firewall.ps1` sebagai Administrator di kedua mesin.
5. Siapkan direktori runtime & recovery `teduh-2host` di kedua mesin:
   ```powershell
   node -e "const { getContext, ensureTopology } = require('./scripts/multisite/stack.cjs'); ensureTopology(getContext({ project: 'teduh-2host' }));"
   ```
   *(Pastikan isi `.multisite-runtime/teduh-2host/topology-manifest.json` identik di kedua mesin.)*

## 2. Menyalakan Stack
*(Jika stack 1-laptop `teduh-multisite` masih jalan di Mesin 1, hentikan dulu sementara dengan `docker compose -p teduh-multisite stop` agar tidak memakan RAM ganda).*

- **Di Mesin 1 (`Site J`):**
  ```powershell
  docker compose --env-file .env.multisite.local --env-file infra/multisite/two-host/.env.2host -f infra/multisite/two-host/docker-compose.site-j.yml up -d
  ```
- **Di Mesin 2 (`Site S` + `global-router` + `Recovery`) — jalankan dalam ~30 detik setelah Mesin 1:**
  ```powershell
  docker compose --env-file .env.multisite.local --env-file infra/multisite/two-host/.env.2host -f infra/multisite/two-host/docker-compose.site-s.yml up -d
  ```
- **Upload aset MinIO & Bootstrap DB (cukup sekali dari Mesin 2):**
  ```powershell
  docker compose --env-file .env.multisite.local --env-file infra/multisite/two-host/.env.2host -f infra/multisite/two-host/docker-compose.site-s.yml --profile asset-ops run --rm asset-admin
  ```
  Akses aplikasi melalui **`http://192.168.18.23:8080`** (atau `http://127.0.0.1:8080` dari Mesin 2).

## 3. Demo Failover 2 Laptop (Matikan Mesin 1 / Cabut Wi-Fi Mesin 1)
1. Lakukan login + checkout beberapa item di `http://192.168.18.23:8080`.
2. Matikan Wi-Fi / stop Docker di **Mesin 1 (`Site J`)**.
3. `global-router` (`:8080`) + `Redis Sentinel` (`sentinel-s` + `sentinel-r`, kuorum 2/3) di **Mesin 2** otomatis mengalihkan HTTP & mempromosikan `redis-session-s` (`172.28.10.12`).
4. Promosikan `pg-a-s` dan `pg-c-s` di **Mesin 2** menjadi Primary agar shard A & C kembali writable:
   ```powershell
   docker exec teduh-2host-pg-a-s-1 su - postgres -c "pg_ctl promote -D /var/lib/postgresql/data -W"
   docker exec teduh-2host-pg-c-s-1 su - postgres -c "pg_ctl promote -D /var/lib/postgresql/data -W"
   ```
5. Refresh browser — user **tetap login**, seluruh order sebelum & sesudah failover **0 data hilang**.

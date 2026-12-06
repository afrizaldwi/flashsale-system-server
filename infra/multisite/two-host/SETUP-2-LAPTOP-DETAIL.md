# Panduan Setup Perangkat Mode 2-Laptop (Ambassador `alpine/socat`)

Panduan ini menjelaskan cara menyiapkan dan menjalankan sistem TEDUH di **2 perangkat terpisah** (Laptop Utama sebagai **Mesin 1 / Site J** dan Laptop Teman atau PC sebagai **Mesin 2 / Site S + global-router + Zona Recovery**) tanpa merusak setup 1-laptop (`teduh-multisite`).

---

## 1. Persyaratan Perangkat & Jaringan
- **Mesin 1 (Site J):** Laptop utama (Windows 11 + Docker Desktop WSL2 + Node.js).
- **Mesin 2 (Site S + global-router + Recovery):** Laptop/PC Windows 10/11 + Docker Desktop (WSL2) + Node.js.
  - **Rekomendasi RAM Mesin 2:** **16 GB RAM** (WSL2 default ~8 GB, sangat lega untuk batas keras ~6,47 GiB / pemakaian riil ~3 GB).
  - **Jika Mesin 2 hanya memiliki 8 GB RAM:** set `TEDUH_BACKEND_MEM_LIMIT=256m` di `.env.2host` dan pastikan aplikasi berat lain di Windows ditutup saat demo.
- **Jaringan:** Kedua perangkat **harus terhubung ke Wi-Fi / Hotspot / kabel LAN yang sama**, dan bisa saling `ping`.

---

## 2. Persiapan File di Kedua Perangkat

### Cara Paling Aman (Disarankan): Via ZIP Siap Pakai
Agar line ending LF pada berkas `frontend/` dan `*.sh` tidak berubah menjadi CRLF oleh Git Windows:
1. Ekstrak arsip proyek (misal `teduh-2host-package.zip`) ke folder kerja di Mesin 2 (misal `E:\teduh-2host`).
2. Pastikan di kedua perangkat terdapat:
   - `.env.multisite.local` (password & token harus **100% sama** di Mesin 1 dan Mesin 2)
   - `infra/multisite/two-host/.env.2host`

*(Jika memakai `git clone` / `git pull origin master`, salin manual `.env.multisite.local` & `.env.2host`, lalu pastikan semua file `*.sh` dan `frontend/**/*.{css,js,svg}` berformat **LF** sebelum `up`.)*

### Cek & Sesuaikan IP di `infra/multisite/two-host/.env.2host`
Jalankan `ipconfig` di kedua perangkat, lalu samakan `MESIN_1_IP` dan `MESIN_2_IP` pada **kedua perangkat**:
```env
COMPOSE_PROJECT_NAME=teduh-2host
MESIN_1_IP=192.168.18.14
MESIN_2_IP=192.168.18.23
TEDUH_RUNTIME_ROOT=../../../.multisite-runtime/teduh-2host
TEDUH_RECOVERY_ROOT=../../../.multisite-recovery/teduh-2host
TEDUH_BACKEND_COUNT_J=2
TEDUH_BACKEND_COUNT_S=2
TEDUH_BACKEND_MEM_LIMIT=512m
TEDUH_GLOBAL_PORT=8080
```
> **Catatan:** Seluruh jaringan pada `docker-compose.site-j.yml` dan `docker-compose.site-s.yml` memakai subnet eksplisit `10.88.1.0/24` s/d `10.88.11.0/24` agar tidak pernah bertabrakan dengan subnet Wi-Fi/Hotspot `192.168.x.x` maupun Docker `172.x.x.x`.

---

## 3. Langkah Setup Berurutan

### Langkah 1 — Buka Windows Firewall (Mesin 1 & Mesin 2)
Buka **PowerShell (Run as Administrator)** di folder proyek pada **kedua perangkat**, lalu jalankan:
```powershell
powershell -ExecutionPolicy Bypass -File .\infra\multisite\two-host\open-firewall.ps1
```
Pastikan muncul: `Firewall rule 'TEDUH 2-Host Cross-Site' siap!`.

### Langkah 2 — Inisialisasi Runtime Manifest (Mesin 1 & Mesin 2)
Jalankan di **kedua perangkat**:
```powershell
node -e "const { getContext, ensureTopology } = require('./scripts/multisite/stack.cjs'); ensureTopology(getContext({ project: 'teduh-2host' }));"
```
Jika di Mesin 1 sebelumnya pernah menjalankan mode 1-laptop (`teduh-multisite`), hentikan dulu sementara agar tidak memakan RAM ganda:
```powershell
docker compose -p teduh-multisite stop
```

### Langkah 3 — Nyalakan Mesin 2 (`Site S` + `global-router` + `Recovery`) Terlebih Dahulu
Di **Mesin 2**:
```powershell
docker compose --env-file .env.multisite.local --env-file infra/multisite/two-host/.env.2host -f infra/multisite/two-host/docker-compose.site-s.yml up -d --build
```
*(Saat pertama kali, Docker akan mem-build `teduh-backend:multisite`, `teduh-pgpool:4.6-alpine`, dan `teduh-minio:local` secara otomatis. Tunggu hingga selesai).*

### Langkah 4 — Nyalakan Mesin 1 (`Site J`)
Di **Mesin 1** (jalankan setelah `pg-b-s` dan `redis-session-s` di Mesin 2 menyala):
```powershell
docker compose --env-file .env.multisite.local --env-file infra/multisite/two-host/.env.2host -f infra/multisite/two-host/docker-compose.site-j.yml up -d --build
```
*(Jika `pg-b-j` sempat timeout di percobaan pertama karena Mesin 2 belum selesai build, hapus volume parsialnya lalu jalankan `up -d` ulang: `docker rm -f teduh-2host-pg-b-j-1; docker volume rm -f teduh-2host_pg-b-j-data; docker compose ... up -d`).*

### Langkah 5 — Upload Aset MinIO & Bootstrap Database Lintas 2 Laptop
1. **Upload 28 aset ke `minio-j` & `minio-s` (jalankan di Mesin 2):**
   ```powershell
   docker compose --env-file .env.multisite.local --env-file infra/multisite/two-host/.env.2host -f infra/multisite/two-host/docker-compose.site-s.yml --profile asset-ops run --rm asset-admin
   ```
2. **Bootstrap shard lintas 2 host (jalankan di Mesin 1):**
   ```powershell
   node -e "const { getContext, ensureTopology } = require('./scripts/multisite/stack.cjs'); const { bootstrapShards } = require('./scripts/multisite/bootstrap-shards.cjs'); (async()=>{ const ctx=getContext({ project:'teduh-2host' }); ctx.viaPgContainer='teduh-2host-pg-a-j-1'; await bootstrapShards(ctx, ensureTopology(ctx), { openWindow:true, resetRights:true, syntheticBuyers:true, syntheticBuyerCount:3000, allowResetWithOrders:true }); console.log('2HOST_BOOTSTRAP_DONE'); })();"
   ```
3. **Sinkronkan pooler & backend setelah bootstrap:**
   - Di **Mesin 1**:
     ```powershell
     docker restart teduh-2host-pool-a-j-1 teduh-2host-pool-b-j-1 teduh-2host-pool-c-j-1 teduh-2host-backend-j-1 teduh-2host-backend-j-2
     ```
   - Di **Mesin 2**:
     ```powershell
     docker restart teduh-2host-pool-a-s-1 teduh-2host-pool-b-s-1 teduh-2host-pool-c-s-1 teduh-2host-backend-s-1 teduh-2host-backend-s-2
     ```

### Langkah 6 — Verifikasi Kesiapan Demo
Dari browser atau PowerShell di Mesin 1 maupun Mesin 2:
```powershell
node -e "(async()=>{ for (const s of ['site-j','site-s']) { const r = await fetch('http://192.168.18.23:8080/_site/'+s+'/api/health'); console.log(s, r.status, await r.json()); } })()"
```
Pastikan kedua situs menjawab `200 { writable: true }`.

---

## 4. Pemulihan Pasca-Failover / Kembali ke Kondisi Awal
- **Jika ingin mengulang demo 2-host dari awal bersih** (setelah uji failover yang mempromosikan `pg-a-s`/`pg-c-s` dan mengubah `docker-compose.site-s.yml`):
  1. Kembalikan `docker-compose.site-s.yml` ke versi asli (`git checkout -- infra/multisite/two-host/docker-compose.site-s.yml`).
  2. Di kedua mesin jalankan `down -v --remove-orphans`, lalu ulangi Langkah 2–6.
- **Jika ingin kembali ke mode 1-laptop (`teduh-multisite`) di Mesin 1:**
  ```powershell
  docker compose --env-file .env.multisite.local --env-file infra/multisite/two-host/.env.2host -f infra/multisite/two-host/docker-compose.site-j.yml down
  docker compose -p teduh-multisite start
  ```

---

## 5. Troubleshooting Cepat Hari-H
| Gejala Error | Penyebab | Solusi Cepat |
| :--- | :--- | :--- |
| `.ps1 cannot be loaded` | ExecutionPolicy PowerShell | Jalankan dengan `powershell -ExecutionPolicy Bypass -File ...` |
| `pg-node-entrypoint.sh` exit `126` / `2` | File `.sh` masih CRLF | Ekstrak dari ZIP atau konversi seluruh `*.sh` ke LF (`\n`) |
| `Frontend manifest differs from source` | File `frontend/` masih CRLF | Timpa folder `frontend\` dari ZIP laptop utama |
| `socat: Host is unreachable` | Subnet Docker bentrok LAN atau Firewall blokir | Pastikan subnet `10.88.x.0/24` aktif & jalankan `open-firewall.ps1` |
| `503 writable: false` setelah bootstrap | Pooler/Backend start sebelum bootstrap | Restart `pool-a/b/c-*` lalu `backend-*` di kedua mesin |

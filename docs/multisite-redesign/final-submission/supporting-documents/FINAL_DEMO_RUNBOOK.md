# TEDUH Elastic Multi-Site Flash Sale — Final Live Demo Runbook

**Proyek:** TEDUH Flash Sale E-Commerce (`teduh-multisite`, Revision 2 — Elastic Multi-Site Sharding)  
**Identitas Akademik:** Cloud Computing · Kelompok 1 · Prodi Sistem Informasi · UIN Sunan Ampel Surabaya · Semester 5 (Dosen Pengampu: Pak Yasin)  
**Host Target:** Windows 11 + Docker Desktop WSL2 (`127.0.0.1:8080`, `31` kontainer default `N=3`, `5,632 MiB` / `5.50 GiB` total batas Compose)

> [!CAUTION]
> **ATURAN KESELAMATAN SEBELUM DEMO:**
> 1. **DILARANG** menjalankan `docker compose down -v`, `docker volume rm`, `docker system prune`, atau perintah penghapusan pada proyek **`rapid-mind`** (`6` kontainer) maupun **`manajemen-kost`** (`4` kontainer), serta folder **`backups/`** (`*.dump` host historis).
> 2. **DAEMON KONTROLER PERSISTEN (DIPERBAIKI PADA V5):** `node scripts/multisite/stack.cjs up` otomatis menjalankan **`db-scaler.cjs daemon`** melalui peluncur terpisah Windows (`win32_wmi_detached`) agar tetap hidup persisten meskipun subshell keluar, dilengkapi *stale-PID cleanup* dan blokir instans ganda. Gunakan `node scripts/multisite/stack.cjs ps` untuk memverifikasi `dbScalerDaemon.running: true`, `daemon-restart` untuk memulai ulang aman, atau `daemon-stop` / `down` untuk berhenti bersih (`daemon_stop`).
> 3. Perintah destruktif DRP pada **Bagian 5B** hanya boleh dijalankan pada fixture terisolasi (`teduh-ms-r4` atau di akhir demo setelah demo fitur bisnis selesai) karena memicu failover situs atau menghentikan kontainer sementara.

---

## 0. Ringkasan Cakupan Demo

| Bagian Demo | Fokus Materi Kuliah (5 Pertemuan: P1–P5) | Aman Non-Destruktif? | Perkiraan Durasi |
|---|---|---|---|
| **A. Pre-Flight & Kesehatan Stack** | Kontainer `teduh-multisite`, Pgpool, Redis Sentinel `teduh-sessions`, `recovery-backup`, integritas `940` unit | Ya (Read-Only) | 2 menit |
| **B. Storefront, CDN MinIO & Pembelian** | UI Storefront `:8080`, CDN `MISS -> HIT`, sesi terdistribusi, checkout multi-item atomik, struk UUID | Ya | 3 menit |
| **C. Sharding, Idempotency & R/W Split** | Verifikasi buket `(id*37)%4096` & `sha256%4096`, `200 DUPLICATE`, `409 CONFLICT`, `SHOW pool_nodes` | Ya | 3 menit |
| **D. Elastisitas Backend & DB Daemon** | Observasi multi-sinyal `db-scaler`, skala backend stateless tanpa putus sesi | Ya (`daemon-start` / `backend-scaler`) | 3 menit |
| **E. Backup Terjadwal & Restore Point** | Snapshot `30s` scheduled dump (`/recovery/scheduled/latest.json`) & `backup-manager create/verify` | Ya (Hanya baca & tulis direktori recovery baru) | 2 menit |
| **F. Reset Bersih Pasca-Demo** | Mengembalikan stok `940` unit kanonik untuk sesi berikutnya | Mereset tabel transaksi `teduh-multisite` | 1 menit |

---

## 1. Langkah 1 — Pre-Flight Check Sebelum Presentasi

Jalankan di PowerShell pada root repositori `D:\Kuliah\SEM 5\Cloud Computing\Flash-sale_E-Commerce\`:

```powershell
# 1. Pastikan 31 kontainer teduh-multisite aktif dan daemon otonom berjalan
node scripts/multisite/stack.cjs up
node scripts/multisite/stack.cjs ps

# 2. Verifikasi proyek lain (rapid-mind & manajemen-kost) TIDAK terganggu (tetap exited/aman)
docker ps -a --format "table {{.Names}}\t{{.Status}}" | Select-String "rapid-mind|kost"

# 3. Verifikasi endpoint API & konservasi stok awal (atau pasca-E2E)
Invoke-RestMethod http://127.0.0.1:8080/api/health | ConvertTo-Json
Invoke-RestMethod http://127.0.0.1:8080/api/stats | ConvertTo-Json -Depth 4

# 4. Pastikan Redis Sentinel Quorum = 3 dan master bernama teduh-sessions
docker exec teduh-multisite-redis-sentinel-j-1 redis-cli -p 26379 sentinel ckquorum teduh-sessions
docker exec teduh-multisite-redis-sentinel-j-1 redis-cli -p 26379 sentinel get-master-addr-by-name teduh-sessions

# 5. Pastikan backup terjadwal 30 detik berjalan sehat
Get-Content ".multisite-recovery/teduh-multisite/scheduled/latest.json"
```

**Output yang diharapkan:**
- `stack.cjs ps`: seluruh `31` kontainer status `Up ... (healthy)`, `dbScalerDaemon.running: true`, `recoveryBackupScheduler.verified: 3`.
- `/api/health`: `"writable": true`.
- `/api/stats`: `"negative_stock": 0, "stock_mismatches": 0`, total hak (`spendable + sold = 940` per total semua SKU).
- Sentinel `ckquorum teduh-sessions`: `OK 3 usable Sentinels. Quorum and failover authorization can be reached`.

---

## 2. Langkah 2 — Demo Alur Bisnis & CDN MinIO (`P1, P2, P5`)

1. Buka browser ke **`http://127.0.0.1:8080`**.
2. Buka tab **Network** di Chrome DevTools (`F12`), muat ulang halaman (`Ctrl+Shift+R`):
   - Tunjukkan **`GET /api/products`** hanya mengembalikan JSON ringan + URL `/assets/product-images/*.webp` (backend/PostgreSQL tidak mengirim byte gambar).
   - Tunjukkan permintaan gambar `/assets/product-images/*.webp` mengembalikan header **`X-Edge-Site`** dan **`X-Cache-Status`** (`MISS` pada hit pertama setelah purge/start, lalu **`HIT`** pada refresh berikutnya).
3. Login sebagai akun demo **Alya** (menguji `POST /api/session/demo-login` dan penyimpanan sesi terdistribusi ke Redis `teduh-sessions`).
4. Tambahkan beberapa SKU ke keranjang multi-item (menguji validasi kuota `max_per_user`), lanjut ke modal checkout, perlihatkan:
   - **Alamat pengiriman** ditampilkan sebagai **read-only snapshot** sesuai batasan ruang lingkup P1 (`orders.delivery_address`).
   - Pilih metode pembayaran simulasi (**QRIS / E_WALLET / BANK_TRANSFER**) lalu klik **Konfirmasi Checkout**.
   - Tunjukkan nomor pesanan ter-namespace (`<shardIdx> * 10^12 + seq`, misalnya `1000000000001` atau `2000000000001`), **UUID receipt**, dan status **201 CREATED**.

---

## 3. Langkah 3 — Demo Arsitektur Multi-Shard, Pgpool-II & Idempotency (`P2, P3`)

```powershell
# A. Perlihatkan status node Primary & Sync Standby di Pgpool-II Jakarta & Surabaya
docker exec teduh-multisite-pool-a-j-1 pcp_node_info -h 127.0.0.1 -p 9898 -U pcp_admin -n 0 -w
docker exec teduh-multisite-pg-a-j-1 psql -U postgres -d flashsale -c "SELECT application_name, state, sync_state FROM pg_stat_replication;"
docker exec teduh-multisite-pg-b-s-1 psql -U postgres -d flashsale -c "SELECT application_name, state, sync_state FROM pg_stat_replication;"

# B. Jalankan suite verifikasi integritas checkout (concurrent retries -> 1 created / 9 dup, 409 conflict, last-unit race)
# PERINGATAN: verify-c4.cjs akan mereset stok & order ke kondisi awal 940 unit di akhir eksekusinya!
node scripts/multisite/verify-c4.cjs
```

---

## 4. Langkah 4 — Demo Elastisitas Stateless Backend & DB Autoscaler (`P3`)

### 4A. Observasi Multi-Sinyal Control Plane DB (`Non-Destruktif`)
```powershell
node scripts/multisite/db-scaler.cjs observe
Get-Content ".multisite-runtime/teduh-multisite/db-scaler-daemon.jsonl" -Tail 5
```
Jelaskan di hadapan dosen:
- `db-scaler.cjs` berada **di luar jalur request HTTP**, memantau CPU PostgreSQL, rasio koneksi, `lockWaits`, latensi probe SQL, `orders/s`, `skewRatio`, RAM host, dan status DR (`PROTECTED` + `drActive: false`).
- Jika hanya CPU naik atau hanya backend jenuh (`CPU_ONLY` / `BACKEND_SATURATION`), negative gate **menolak** scale-out database.
- Floor default operasional adalah **`SCALER_SCALE_IN_FLOOR=3`** (`N=3 -> 4 -> 3`), sedangkan uji batas bawah **`N=2`** pada C8.4 diaktifkan lewat konfigurasi eksplisit `SCALER_SCALE_IN_FLOOR=2`.

### 4B. Demo Skala Backend Stateless (`2+2 -> 3+3 -> 2+2`) Tanpa Memutus Sesi
```powershell
# Skala out Surabaya/Jakarta ke 3 replika per situs:
node scripts/multisite/backend-scaler.cjs --site=all --replicas=3
# Cek storefront di http://127.0.0.1:8080 — sesi login Alya tetap aktif tanpa re-login karena tersimpan di Redis Sentinel!
# Kembalikan ke konfigurasi default 2+2:
node scripts/multisite/backend-scaler.cjs --site=all --replicas=2
```

---

## 5. Langkah 5 — Demo Backup Terjadwal & Poin Pemulihan Kompatibel (`P4`)

### 5A. Verifikasi Aman (Non-Destruktif)
```powershell
# 1. Buat backup cut kompatibel (pg_basebackup + pg_dump + MinIO snapshot) dengan ID unik 'demo-cut'
node scripts/multisite/backup-manager.cjs create demo-cut

# 2. Verifikasi integritas checksum SHA-256 & header pg_restore --list (WAJIB menyertakan <cutId>)
node scripts/multisite/backup-manager.cjs verify demo-cut

# 3. Inspeksi isi artefak recovery di disk
Get-ChildItem ".multisite-recovery/teduh-multisite/cuts/demo-cut"
Get-ChildItem ".multisite-recovery/teduh-multisite/scheduled"
```

### 5B. PERINGATAN KERAS — Perintah Simulasi Destruktif (JANGAN Jalankan Saat Demo Biasa)

> [!WARNING]
> Skrip di bawah ini **MENGHENTIKAN / MERUSAK KONTENER & VOLUME** atau **MEMICU FAILOVER SITUS**. Jangan jalankan selama presentasi UI utama kecuali memang sedang mendemokan uji pemulihan khusus di lingkungan terisolasi:
> - `node scripts/multisite/verify-c7.cjs` -> memicu pemadaman seluruh situs Jakarta lalu Surabaya pada `teduh-multisite` sebelum memulihkannya kembali (`pg_rewind` + `PROTECTED`).
> - `node scripts/multisite/verify-r4-dr.cjs` -> berjalan pada namespace terisolasi **`teduh-ms-r4`** (menghapus semua volume di fixture `teduh-ms-r4` setelah selesai), membutuhkan waktu beberapa menit dan RAM/CPU besar.

---

## 6. Langkah 6 — Pemulihan Bersih Pasca-Demo (`Clean Canonical 940`)

Jika Anda ingin mengosongkan order uji dan mengembalikan stok hak persis `940` unit siap pakai (`200+50+300+120+90+40+80+60`):

```powershell
node scripts/multisite/bootstrap-shards.cjs --canonical-940 --reset-rights --allow-reset-with-orders --open-window
node tests/e2e/run-e2e.js --base-url=http://127.0.0.1:8080   # Opsional jika BRAVE_BIN terpasang (menyisakan 1 order contoh teraudit)
node scripts/multisite/verify-c13-final.cjs
```

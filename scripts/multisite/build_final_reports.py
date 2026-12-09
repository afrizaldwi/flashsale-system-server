"""Generate the exact six Indonesian academic reports covering 5 meetings (P1 Arch, P1 DRP, P2, P3, P4, P5) in Markdown and DOCX, plus portable final-submission packaging."""

import json
import re as regex
import shutil
import zipfile
from pathlib import Path
from docx_academic_builder import md_to_academic_docx

ROOT = Path(__file__).resolve().parents[2]
RES = ROOT / 'results' / 'multisite'
REDESIGN = ROOT / 'docs' / 'multisite-redesign'
FINAL_SUB = REDESIGN / 'final-submission'
OUT_MD = FINAL_SUB / 'report-sources'
OUT_DOCX = FINAL_SUB / 'reports'
SRC_EVIDENCE = REDESIGN / 'reports' / 'evidence'
SUB_EVIDENCE = FINAL_SUB / 'evidence'
SUB_DIAGRAMS = FINAL_SUB / 'diagrams'
SUB_SUPPORT = FINAL_SUB / 'supporting-documents'


def load_json(rel: str) -> dict:
    raw = (RES / rel).read_bytes()
    txt = raw[2:].decode('utf-16-le') if raw.startswith(b'\xff\xfe') else raw.decode('utf-8-sig')
    return json.loads(txt)


def main():
    json_summaries = [
        'q1-million/q1-summary.json',
        'q1-million-v4/v4-summary.json',
        'q1-million-v4/v4-t2-million-visitors-repeat.json',
        'q1-million-v4/v4-t3-10min-exact-1m.json',
        'q1-million-v4/v4-t3-10min-ops-overhead.json',
        'q1-million-v4/v4-scarce-940-arrival.json',
        'v5-daemon/v5-daemon-scale.json',
        'f1-perf/f1-summary.json',
        'f1-perf/f1-cand4a-1000vu-60s.json',
        'f2-capacity/f2-1m-model.json',
        'r1-scalability/r1-summary.json',
        'r2-opt/r2-verification.json',
        'r3-c10/r3-summary.json',
        'r4-dr/r4-dr-verification.json',
        'r4-dr-v2/r4-dr-v2-verification.json',
        'c11-dr/c11-dr-verification.json',
        'c13-final/c13-acceptance.json',
    ]
    # Also cover every other literal load_json() used later in this builder.
    # This keeps the cleanup below behind a complete evidence preflight.
    required_json = set(json_summaries)
    required_json.update(regex.findall(r"load_json\(['\"]([^'\"]+)['\"]\)", Path(__file__).read_text(encoding='utf-8')))
    missing = [str(RES / rel) for rel in sorted(required_json) if not (RES / rel).is_file()]
    if missing:
        raise FileNotFoundError(
            'Cannot rebuild final reports; required evidence inputs are missing:\n'
            + '\n'.join(missing)
        )

    # Clean only generated staging dirs (keep OUT_DOCX intact so manual .drawio/.docx extras aren't wiped)
    for d in (OUT_MD, SUB_EVIDENCE, SUB_DIAGRAMS, SUB_SUPPORT):
        if d.exists():
            shutil.rmtree(d, ignore_errors=True)
        d.mkdir(parents=True, exist_ok=True)
    OUT_DOCX.mkdir(parents=True, exist_ok=True)

    # Copy canonical visual assets & JSON summaries so submission ZIP is 100% self-contained
    for png in sorted(SRC_EVIDENCE.glob('*.png')):
        shutil.copy2(png, SUB_EVIDENCE / png.name)
    for png in sorted(SRC_EVIDENCE.glob('diagram_*.png')):
        shutil.copy2(png, SUB_DIAGRAMS / png.name)
    drawio_src = REDESIGN / 'diagrams' / 'TEDUH_MULTI_SITE.drawio'
    shutil.copy2(drawio_src, SUB_DIAGRAMS / 'TEDUH_MULTI_SITE.drawio')

    for rel in json_summaries:
        shutil.copy2(RES / rel, SUB_EVIDENCE / Path(rel).name)

    # Copy V2 pre-replay strict NDJSON/JSON ACK ledgers into evidence/r4-dr-v2-ledgers/
    for cyc in ('cycle1', 'cycle2'):
        dst_cyc = SUB_EVIDENCE / 'r4-dr-v2-ledgers' / cyc
        dst_cyc.mkdir(parents=True, exist_ok=True)
        for fp in sorted((RES / 'r4-dr-v2' / 'ledgers' / cyc).glob('*')):
            if fp.is_file():
                shutil.copy2(fp, dst_cyc / fp.name)

    c4 = load_json('c4-checkout/c4-verification.json')
    c5 = load_json('c5-redis/c5-verification.json')
    c6 = load_json('c6-cdn/c6-verification.json')
    c7 = load_json('c7-ha/c7-verification.json')
    c11 = load_json('c11-dr/c11-dr-verification.json')
    r1 = load_json('r1-scalability/r1-summary.json')
    r2_pre = load_json('r2-opt/r2-preopt-500vu.json')
    r2_4a = load_json('r2-opt/r2-cand4a-500vu.json')
    r2v = load_json('r2-opt/r2-verification.json')
    r3 = load_json('r3-c10/r3-summary.json')
    r4 = load_json('r4-dr/r4-dr-verification.json')
    r4_v2 = load_json('r4-dr-v2/r4-dr-v2-verification.json')
    v4 = load_json('q1-million-v4/v4-summary.json')
    v5 = load_json('v5-daemon/v5-daemon-scale.json')
    f1 = load_json('f1-perf/f1-summary.json')
    f1_1000 = load_json('f1-perf/f1-cand4a-1000vu-60s.json')
    f1_200_r1 = load_json('f1-perf/f1-cand4a-repeat-200vu-r1.json')
    f1_200_r2 = load_json('f1-perf/f1-cand4a-repeat-200vu-r2.json')
    f1_200_r3 = load_json('f1-perf/f1-cand4a-repeat-200vu-r3.json')
    q225 = load_json('f1-perf/f1-cand4a-qual-225vu.json')
    q250 = load_json('f1-perf/f1-cand4a-qual-250vu.json')
    f2 = load_json('f2-capacity/f2-1m-model.json')
    q1 = load_json('q1-million/q1-summary.json')
    c13 = load_json('c13-final/c13-acceptance.json')

    f1_b = f1_1000['throughput']
    f1_l = f1_1000['latencyMs']
    f1_e = f1_1000['technicalErrors']
    f2_d1 = f2['scenarios']['scenario1_1MTotalVisitorsEvent']['derivation']
    f2_s1 = f2['scenarios']['scenario1_1MTotalVisitorsEvent']['sizing']
    f2_d2 = f2['scenarios']['scenario2_1MConcurrentHumanWaitingRoom']['derivation']
    f2_s2 = f2['scenarios']['scenario2_1MConcurrentHumanWaitingRoom']['sizing']
    f2_d3 = f2['scenarios']['scenario3_1MConcurrentHumanUnthrottled']['derivation']
    f2_s3 = f2['scenarios']['scenario3_1MConcurrentHumanUnthrottled']['sizing']
    f2_d4 = f2['scenarios']['scenario4_1MConcurrentAggressiveBots']['derivation']
    f2_s4 = f2['scenarios']['scenario4_1MConcurrentAggressiveBots']['sizing']

    l200 = next(x for x in r3['summaryRows'] if x['run'] == 'r3-ladder-200vu')
    l_browse = next(x for x in r3['summaryRows'] if x['run'] == 'r3-1000vu-browse-r1')
    l_cdn = r3['cdnAssets']
    l_race = r3['race50vs500']
    l_wr = r3['waitingRoomSeparateExperiment']
    r3_std_r2 = next(x for x in r3['summaryRows'] if x['run'] == 'r3-1000vu-cstd-r2')
    r3_hotskew_r1 = next(x for x in r3['summaryRows'] if x['run'] == 'r3-1000vu-chotskew-r1')

    sc_full1 = r4_v2['results']['DR-R4-DUAL-SITE-FULL-1']
    sc_full2 = r4_v2['results']['DR-R4-DUAL-SITE-FULL-2']
    sc_net = r4_v2['results']['DR-R4-NET-ISOLATE']
    sc_allbe = r4_v2['results']['DR-R4-ALL-BE-DOWN']
    sc_sched = r4_v2['results']['DR-R4-SCHED-RESTORE']
    sc_pair = r4_v2['results']['DR-R4-SHARD-PAIR-WAL-PASS']
    sc_crash = r4_v2['results']['DR-R4-CRASH-PROV-RETIRE']

    q1_t1 = q1['t1']
    q1_t2 = q1['t2']
    q1_t3_lad = q1['t3']['ladder']
    q1_t3_ev = q1['t3']['event600s']
    q1_t4_ov = q1['t4']['overload']
    q1_t4_sc = q1['t4']['scarce940']

    v4_t2 = v4['t2_repeat']
    v4_t3b = v4['t3_exact_repeat']
    v4_t3o = v4['t3_operational_overhead']
    v4_ops_tel = v4['t3_operational_overhead_telemetry']
    v4_sc = v4['scarce_940_arrival']
    v4_cid = v4['commit_in_doubt_reconciliation']
    c13_d = c13['autonomousDaemons']['dbScalerDaemon']

    reports = []

    # ==================================================================
    # LAPORAN 1 — PERTEMUAN 1 (1/2): SPESIFIKASI ARSITEKTUR SISTEM
    # ==================================================================
    r1_md = f"""# Laporan Pertemuan 1 — Spesifikasi Arsitektur Sistem

**Proyek:** TEDUH Elastic Multi-Site Flash Sale E-Commerce (`teduh-multisite`, Revision 2)  
**Identitas Akademik:** Cloud Computing · Kelompok 1 (Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho) · Prodi Sistem Informasi · UIN Sunan Ampel Site S · Semester 5  
**NIM Anggota:** `[NIM Masing-Masing Anggota — Lengkapi Sebelum Penyerahan]`  
**Dosen Pengampu:** Pak Yasin (`[Nama Lengkap & Gelar Dosen]`)  
**Tanggal Kompilasi Teknis:** `26 November 2026` · **Tanggal Pengumpulan Resmi:** `[Tanggal Pengumpulan Resmi]`  

---

## 1. Tujuan dan Konteks Arsitektur

Dokumen pertama Pertemuan 1 ini menetapkan **spesifikasi arsitektur lengkap sistem** lintas lima pertemuan praktikum untuk platform e-commerce flash sale **TEDUH** (arsitektur *Elastic Multi-Site Sharding*). Sesuai arahan kuliah oleh **Pak Yasin**, perancangan infrastruktur awan tidak dimulai dari sekadar memilih daftar perangkat atau memperbanyak replika secara buta, melainkan berangkat dari **kebutuhan proses bisnis transaksional** serta identifikasi titik sumbatan tulis (*write bottleneck*) dan *single point of failure*.

Arsitektur ini menolak rancangan lama *global single-primary database* karena seluruh transaksi penulisan keranjang multi-item akan mengantre pada satu node induk tunggal meski jumlah backend maupun replika baca diperbanyak. Sebagai solusi terdistribusi, penulisan dipecah menjadi **shard database independen (default `3` shard aktif, minimum `2`, dapat bertambah elastis menjadi `4` ke atas)** yang disebar bersilang di dua domain kegagalan logis (**Site J** dan **Site S**) ditambah **Zona Recovery & Control Plane** di luar jalur request HTTP.

---

## 2. Diagram Arsitektur Tiap Pertemuan

Bagian ini merangkum evolusi arsitektur sistem pada kelima pertemuan praktikum dalam format diagram blok ringkas yang selaras dengan implementasi aktual `teduh-multisite`.

### 2.1 Pertemuan 1 — Planning & Application Setup

![Gambar 1.1 Arsitektur Logis Aplikasi TEDUH, Sesi Terpusat, Sharding PostgreSQL & Rencana DRP](../evidence/diagram_13_Ringkas_P1_Arsitektur.png)

*Arsitektur logis aplikasi TEDUH, sesi demo terpusat pada Redis Sentinel, sharding transaksi PostgreSQL, dan rencana cadangan DRP.*

### 2.2 Pertemuan 2 — Containerization

![Gambar 1.2 Topologi Kontainerisasi 31 Kontainer, 11 Jaringan Terisolasi, Pgpool-II & Volume Persisten](../evidence/diagram_14_Ringkas_P2_Containerization.png)

*Topologi orkestrasi Docker Compose multi-situs (`31` kontainer default), segmentasi jaringan app/data/recovery, serta volume persisten.*

### 2.3 Pertemuan 3 — Stress Testing & Autoscaling

![Gambar 1.3 Pemisahan Data Plane (Nginx) dan Control Plane (Controller Host Eksternal)](../evidence/diagram_15_Ringkas_P3_Autoscaling.png)

*Pemisahan data plane dan control plane, penyeimbang beban Nginx dengan resolusi DNS 5 detik, serta kontroler elastisitas eksternal di host.*

### 2.4 Pertemuan 4 — Disaster Recovery Test & Restore

![Gambar 1.4 Alur Backup Fisik/Logis, Arsip WAL Kontinu, Fencing & Rekonsiliasi ACK](../evidence/diagram_16_Ringkas_P4_Disaster_Recovery.png)

*Backup fisik dan logis, arsip WAL kontinu, fencing anti split-brain, pemulihan ke volume kosong, dan rekonsiliasi pengakuan transaksi.*

### 2.5 Pertemuan 5 — File Management & Content Delivery Network (CDN)

![Gambar 1.5 Pemisahan Jalur API dan Aset, Dual-Origin MinIO, Dua Edge Cache & Fallback Express](../evidence/diagram_17_Ringkas_P5_CDN.png)

*Pemisahan jalur `/api/` dan `/assets/`, dual-origin object storage MinIO, dua edge cache Nginx LRU, serta fallback darurat ke Express.*

---

## 3. Arsitektur Aplikasi, Kontrak Bisnis, & Pemisahan Kontroler

Setiap pengunjung dan pembeli melewati alur bisnis penuh dari penjelajahan katalog hingga penerimaan struk transaksi bernomor unik global:

**Tabel 1.1 — Batasan Ruang Lingkup Fungsional & Kontrak Transaksional**

| Domain Bisnis | Perilaku Implementasi Terverifikasi | Alasan Desain & Ruang Lingkup |
|---|---|---|
| **Identitas & Sesi** | Login demo via `POST /api/session/demo-login` (`Alya`, `Bima`, `Citra`, + akun uji) disimpan terpusat pada cluster Redis Sentinel `teduh-sessions` | Memfokuskan pembuktian pada ketahanan sesi terdistribusi lintas kontainer dan lintas situs tanpa kompleksitas OAuth eksternal. |
| **Alamat Pengiriman** | Ditampilkan sebagai **read-only snapshot** (`default_address` dari shard pemilik pembeli, dibekukan permanen ke kolom `orders.delivery_address`) | Menjaga fokus komputasi awan sekaligus menjamin riwayat faktur tidak berubah bila profil diubah. |
| **Pembayaran Simulasi** | Pilihan `QRIS`, `BANK_TRANSFER`, dan `E_WALLET` (`SIMULATED_PAID`), dengan **harga & subtotal dihitung otoritatif oleh PostgreSQL** | Menghindari ketergantungan gateway pembayaran eksternal sambil memastikan validasi harga sisi server aman. |
| **Pasokan Inventori Kanonik** | **`8` SKU berjumlah tepat `940` unit** dipartisi hak stok terpisah (*disjoin*) ke shard aktif | Menjamin hukum kekekalan pasokan global (`Supply = Spendable + Sold + InFlight`) dengan `0` *oversell* di balapan konkuren. |
| **Semantik Respons Jujur** | Wajib header `Idempotency-Key` UUIDv4 mentah; membedakan `201 CREATED`, `200 DUPLICATE`, `409 LOCAL_STOCK_UNAVAILABLE`, `409 SOLD_OUT`, dan `409 IDEMPOTENCY_CONFLICT` | Memberi umpan balik akurat saat stok shard lokal habis dibanding habis global maupun konflik pemakaian kunci. |

**Tabel 1.2 — Pemisahan Jalur Data (Data Plane) dan Kontrol (Control Plane)**

| Komponen | Posisi | Tanggung Jawab Utama |
|---|---|---|
| **Global Router & Ingress Nginx** | *Data Plane* / Jalur Request | Menerima trafik HTTP `:8080`, menjalankan **WAF ringan & Honeypot** di tepi terluar, menimpa `X-Forwarded-For` / `X-Real-IP` dengan `$remote_addr`, menerapkan *rate limiting* per IP asli, membagi request `/api/` via round-robin dengan failover pasif, serta membelokkan `/assets/` ke edge CDN. |
| **Express Backend (`backend-j/s`)** | *Stateless Compute* | Menghitung rute shard `O(1)` di memori (`(buyer_id * 37) % 4096` dan `SHA-256(key) % 4096`), memisahkan pool penulis/kunci/katalog, menerapkan *circuit breaker* pool DB, memvalidasi token operator (`X-Monitor-Token`) pada `/api/admin/*`, serta memvalidasi sesi ke Redis Sentinel (`AUTH_SECRET`). |
| **Host Controller (`db-scaler` & `backend-scaler`)** | *Control Plane* / Proses Host | Memantau CPU DB, rasio koneksi, antrean kunci, latensi probe, dan status DR, lalu memicu penskalaan kontainer atau migrasi shard di luar jalur request HTTP. |
| **Batas Kontroler** | Bukan Proxy HTTP | Request pengguna tidak pernah melewati kontroler; proses *basebackup* atau migrasi shard tidak memblokir thread Nginx. |

---

## 4. Keputusan Desain Database, Keamanan Edge, DRP, CDN, & Batasan Jujur

- **Database Partitioned & SyncRep:** Setiap shard memiliki Pgpool-II dengan *read/write split* (`num_init_children = 64`), Primary PostgreSQL 16 sebagai penulis tunggal per shard, dan Sync Standby di situs pasangan (`synchronous_commit = on`, `FIRST 1`) agar transaksi `201 CREATED` terjamin lintas situs sebelum diakui. Backend terhubung menggunakan peran *least-privilege* `teduh_app` (`FLASH_APP_DB_USER`), dengan dukungan batas waktu pembayaran `PAYMENT_TIMEOUT_SECONDS=300` (`PENDING -> CONFIRMED / EXPIRED`).
- **Pemisahan Pool, Circuit Breaker, & Optimasi Write-Path:** Jalur kunci idempotensi lintas shard dipisahkan ke pool khusus (`keyPools`, default Compose `8`) di luar pool penulis (`writerPools`, default Compose `10`) dengan kueri 1-RTT CTE sehingga memangkas waktu eksekusi lintas shard secara signifikan. Backend juga dilengkapi *circuit breaker* (`CIRCUIT_BREAKER_POOL_THRESHOLD=5`) yang menolak checkout dengan `503` saat pool DB jenuh untuk mencegah *avalanche effect*.
- **Keamanan Berlapis (WAF, Honeypot, Rate-Limit Real-IP, & Proteksi Cache):** `global-router.conf` memblokir User-Agent scanner (`sqlmap`, `nikto`, `nmap`, dll.) dan pola SQLi/XSS/Path Traversal serta menyediakan endpoint *honeypot* (`/.env`, `/.git`, `/wp-login.php`, dll.) yang mengembalikan `403 JSON` dan mencatat `SECURITY_EVENT` ke `stderr`. `site-ingress.conf.template` mengekstrak IP asli via `set_real_ip_from` agar `limit_req` berlaku per pengguna. Selain itu, `AUTH_SECRET` wajib seragam antar instans, `/api/admin/*` wajib menyertakan `X-Monitor-Token` (`MONITOR_OPERATOR_TOKEN`), dan `redis-cache-{{j,s}}` diproteksi kata sandi (`FLASH_CACHE_REDIS_PASSWORD`).
- **Keterbatasan Jujur Lingkungan Lokal:** Seluruh domain Site J, Site S, dan Zona Recovery tetap berjalan di atas **1 host lokal (single-node Docker)** dengan `1` `global-router` dan `1` `recovery-backup`. Detail risiko bencana, target `RTO/RPO`, *hard fencing*, dan SLA bulanan disajikan pada laporan Pertemuan 1 terpisah (**`02_P1_Disaster_Recovery_Plan.docx`**).
"""
    reports.append(('01_P1_Spesifikasi_Arsitektur_Sistem', {
        'meeting_label': 'Pertemuan 1 (Dokumen 1/2) — Spesifikasi Arsitektur Sistem',
        'title': 'Spesifikasi Arsitektur Multi-Site Elastis TEDUH Flash Sale E-Commerce',
        'subtitle': 'Ringkasan Visual P1–P5, Dual-Active Sharding, Pemisahan Data/Control Plane, Escrow Hak Stok & Dual MinIO CDN',
        'short_header': 'Pertemuan 1: Spesifikasi Arsitektur',
        'honest_status': 'Arsitektur Multi-Site Revision 2 Terverifikasi Lintas P1–P5 (DRP Rinci Disajikan Terpisah)',
    }, r1_md))

    # ==================================================================
    # LAPORAN 2 — PERTEMUAN 1 (2/2): DISASTER RECOVERY PLAN (DRP)
    # ==================================================================
    r2_md = f"""# Laporan Pertemuan 1 — Disaster Recovery Plan (DRP)

**Proyek:** TEDUH Elastic Multi-Site Flash Sale E-Commerce (`teduh-multisite`, Revision 2)  
**Identitas Akademik:** Cloud Computing · Kelompok 1 (Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho) · Prodi Sistem Informasi · UIN Sunan Ampel Site S · Semester 5  
**NIM Anggota:** `[NIM Masing-Masing Anggota — Lengkapi Sebelum Penyerahan]`  
**Dosen Pengampu:** Pak Yasin (`[Nama Lengkap & Gelar Dosen]`)  
**Tanggal Kompilasi Teknis:** `26 November 2026` · **Tanggal Pengumpulan Resmi:** `[Tanggal Pengumpulan Resmi]`  

---

## 1. Tujuan & Posisi Dokumen DRP dalam Pertemuan 1

Laporan ini adalah dokumen **kedua yang berdiri sendiri pada Pertemuan 1** sebagai cetak biru ketahanan bencana (**Disaster Recovery Plan / DRP**) sebelum uji destruktif dijalankan di **Pertemuan 4**. Fokus DRP TEDUH ditetapkan oleh batasan arsitektur Pertemuan 1: **melindungi integritas transaksi terkonfirmasi (0 order hilang pada kegagalan satu situs), mencegah pencabangan histori database (split-brain) saat situs pulih kembali, dan menyediakan rute pemulihan total ketika kedua situs aktif kehilangan volume secara bersamaan**.

![Gambar 1.1 Arsitektur Pemulihan Bencana, Zona Recovery, WAL Kontinu, Fencing & Rekonsiliasi ACK](../evidence/diagram_16_Ringkas_P4_Disaster_Recovery.png)

*Rancangan menyeluruh backup, arsip WAL kontinu, fencing anti split-brain, pemulihan dual-site, dan audit pengakuan transaksi.*

## 2. Arsitektur Zona Recovery, Cadangan Terjadwal, dan Arsip WAL Kontinu

Agar skenario terburuk (hancurnya kedua situs aktif Site J dan Site S serentak) tidak memusnahkan seluruh salinan cadangan, Zona Recovery memisahkan tiga jalur artefak persisten di `.multisite-recovery/<project>/`:
1. **Cut Fisik + Logis Konsisten Lintas Shard (`/recovery/cuts/`):** `backup-manager.cjs` mengeksekusi **`pg_basebackup`** fisik ditambah **`pg_dump -Fc`** per shard aktif beserta validasi digest SHA-256 dan snapshot kepemilikan topologi.
2. **Backup Terjadwal Otomatis (`30 detik`, Retensi `4` *Sliding Window*):** Kontainer `recovery-backup` menjalankan loop cadangan setiap `30 detik` terhadap seluruh shard aktif, disertai pemeriksaan daftar isi `pg_restore --list`, pencatatan metadata (`latest.json`), serta penghapusan otomatis folder tertua sesudah snapshot baru terverifikasi sehingga hanya `4` snapshot terakhir yang dipertahankan di disk. Saat terjadi failover situs, `recovery-backup` otomatis membaca `topology-manifest.json` terbaru dan mem-backup dari Primary yang baru dipromosikan.
3. **Arsip WAL Kontinu (`/recovery-wal`):** Setiap Primary & Standby PostgreSQL mengirim segmen WAL kontinu ke penyimpanan recovery terpisah (`archive_mode=on`), menjadi jembatan krusial antara titik *cut* terakhir hingga detik terjadinya bencana.

> [!WARNING]
> **Prinsip Validasi DRP:** Memverifikasi checksum **SHA-256** berkas arsip dan mengeksekusi **`pg_restore --list`** hanya membuktikan *keutuhan berkas di disk*. Kedua langkah tersebut **tidak pernah cukup** membuktikan sistem dapat bangkit kembali tanpa uji rekonstruksi penuh ke volume kosong yang diikuti transaksi tulis lanjutan.

## 3. Kebijakan Ketahanan State Machine, Hard Fencing (`exit 78`), & `pg_rewind`

Untuk menjawab risiko **situs padam lalu menyala ulang (split-brain)**, desain DRP menetapkan transisi state `PROTECTED -> FENCING -> DEGRADED -> REPROTECTING -> PROTECTED` dengan pagar tiga lapis:
- **`PROTECTED` (Replikasi Sinkron `FIRST 1`):** Transaksi `201 CREATED` hanya diakui sesudah `synchronous_commit=on` ter-flush di Primary maupun Sync Standby lintas situs.
- **`FENCING` (`topology.lock` + `.fenced`):** Saat koordinator mendeteksi kegagalan total situs, penanda persisten **`.fenced`** ditulis ke situs bermasalah dan Pgpool melepas node mati *sebelum* Standby sehat dipromosikan. Kontainer Primary lama yang mencoba hidup lagi tanpa sinkronisasi otomatis ditolak oleh entrypoint dengan **`exit code 78`**.
- **`DEGRADED` Terkendali:** Situs yang masih hidup melanjutkan layanan dengan durabilitas lokal sembari terus mengarsipkan WAL ke zona recovery dan membuka penanda *degraded* secara transparan pada `/api/health`.
- **`REPROTECTING -> PROTECTED` (`pg_rewind`):** Situs yang pulih wajib menjalani **`pg_rewind`** terhadap timeline Primary baru sebelum berkas `.fenced` dihapus, di-*attach* ulang via PCP (`pcp_attach_node`), dan dikembalikan ke mode sinkron penuh.
- **Keamanan Kontrol Operasional & Siklus Order:** Seluruh endpoint administratif yang dipanggil saat koordinasi DR (`/api/admin/reload-manifest`, `/api/admin/invalidate-catalog`, `/api/admin/expire-orders`) mensyaratkan token operator `X-Monitor-Token` (`MONITOR_OPERATOR_TOKEN`), sementara pemulihan penuh dari nol membutuhkan `AUTH_SECRET`, `FLASH_CACHE_REDIS_PASSWORD`, dan peran DB `teduh_app`. Transaksi `PENDING` yang melewati `PAYMENT_TIMEOUT_SECONDS=300` otomatis berubah menjadi `EXPIRED` agar stok dilepas bersih saat pemulihan.

## 4. Matriks Risiko, Target SLA/RPO/RTO & Rancangan Skenario Uji

**Tabel 1.1 — Matriks Risiko Strategis DRP & Rancangan Kontrol Target**

| Ancaman / Gangguan | Dampak Operasional | Rancangan Target **RTO** | Rancangan Target **RPO** | Mekanisme Mitigasi |
|---|---|---|---|---|
| **Henti mendadak sebagian/seluruh `backend-{{j,s}}`** | Antrean API sementara; sesi user rentan putus | `<= 60 detik` | **`0 detik`** (sesi di Redis) | Nginx `max_fails=1`, sesi eksternal `teduh-sessions`, reroute `global-router`. |
| **Kematian Primary Redis Sesi (`redis-session-j`)** | Pelanggan ter-logout massal saat flash sale | `<= 30 detik` | Sesi tersinkron | Kuorum **`2/3` Sentinel (`j, s, r`)** + `resolve-hostnames no` pada driver Redis. |
| **Padam total seluruh kontainer & jaringan 1 situs** | Separuh Primary DB, CDN Edge, & Backend padam | `<= 300 detik` | **`0 detik`** (mode sinkron) | Koordinator HA + `.fenced` + promosi Sync Standby + reroute `global-router`. |
| **Primary lama hidup lagi / partisi jaringan (split-brain)** | Histori `orders` & hak stok terbelah dua | Instan (tolak boot) | **`0` divergensi** | Pagar **`.fenced` (`exit 78`)** & wajib `pg_rewind` sebelum rejoin. |
| **Hilangnya kedua salinan database & MinIO serentak** | Kebuntuan sistem tanpa satu pun replika lokal | `<= 300 detik` | `<= 60 detik` (`0` hilang dgn WAL) | Restore `pg_basebackup`/`pg_dump` dari zona recovery + replay `/recovery-wal` + restore aset MinIO. |
| **Gangguan CDN Edge atau Object Storage lokal** | Gambar storefront gagal dimuat (`404`/`502`) | `<= 30 detik` | **`0` aset rusak** | Failover ingress ke peer edge, peer MinIO `backup_origin`, plus fallback Express. |

**Tabel 1.2 — Spesifikasi Skenario Verifikasi DRP (Dieksekusi di Pertemuan 4)**

| Skenario Pengujian | Deskripsi Gangguan yang Disuntikkan | Kriteria Kelulusan |
|---|---|---|
| **Kegagalan Backend Satu Situs** | Matikan seluruh backend Express Site J saat trafik aktif | Pemindahan rute ke situs sehat tanpa putus sesi maupun duplikasi order (`200 DUPLICATE`). |
| **Padam Total Situs Simetris (Site J & Site S)** | Matikan seluruh layanan 1 situs secara penuh bergantian | Promosi standby sukses `RTO <= 300s`, `0` pesanan terkonfirmasi hilang. |
| **Isolasi Jaringan & Uji Split-Brain** | Putus `37` titik jaringan lintas situs dan coba nyalakan primary lama | Primary lama ditolak menulis dan ditolak booting (**`exit code 78`**). |
| **Kontrol Negatif Restore Tanpa WAL Replay** | Hancurkan 2 salinan shard & pulihkan dari cut **tanpa WAL replay** | **Wajib melanggar `RPO > 60s (FAIL)`** guna membuktikan snapshot berkala saja tidak cukup. |
| **Crash Koordinator Saat Migrasi Shard** | Hentikan koordinator tepat di tengah fase drain/migrasi | Resume otomatis via `topology.lock` dan jurnal dengan `0` selisih stok. |
| **Pemusnahan Total Dual-Site + Replay WAL** | Hancurkan seluruh database, MinIO, Redis, & Ingress kedua situs serentak | Rekonstruksi penuh bersih `<= 300s` RTO, `0` pesanan hilang sebelum replay, `28/28` aset pulih. |
| **Uji Komponen & Commit-in-Doubt** | Matikan Pgpool tunggal, matikan ke-2 cache katalog (`BYPASS`), restart router, & putus koneksi tengah commit | Fallback aman, router pulih cepat, retry commit-doubt membalas `200 DUPLICATE`. |

## 5. Penetapan Proposed SLA `99,9%` Bulanan vs Target Insiden (`RTO/RPO`)

> [!IMPORTANT]
> **Pemisahan Tiga Tingkat Metrik Keandalan:**
> 1. **Proposed Monthly Availability SLA (`99,9%` per `30` Hari = Anggaran Downtime Maksimal `43,2 Menit` / `2.592 Detik`):** Target operasional yang diusulkan untuk kontinuitas layanan storefront & checkout dual-site per bulan kalender.
> 2. **Target Pemulihan Per Insiden (`RTO <= 300s`, `RPO <= 60s`):** Dalam eksekusi uji terisolasi, pemulihan situs tunggal tercatat `< 90 detik` sedangkan rekonstruksi total *cold dual-site wipe* memakan **`175,13 s` – `183,76 s`** (`~2,9–3,1 menit`), menyisakan margin besar di dalam anggaran **`43,2 menit/bulan`**, serta **`0` pesanan terkonfirmasi hilang** dengan pelaporan jujur batas atas paparan waktu `t0 - lastAck` (**bukan** klaim statis `RPO = 0` tanpa dasar).
> 3. **Formula Ketersediaan Komposit Teoretis `99,9975%` (`1 - (1 - 0,995)^2`):** Model teoretis multi-region masa depan jika tiap situs mencapai `99,5%`; **bukan** hasil pengukuran laptop lokal yang dibatasi `1` `global-router` dan `1` volume recovery.
"""
    reports.append(('02_P1_Disaster_Recovery_Plan', {
        'meeting_label': 'Pertemuan 1 (Dokumen 2/2) — Disaster Recovery Plan (DRP)',
        'title': 'Disaster Recovery Plan (DRP) Multi-Site, Hard Fencing, dan Target SLA/RTO/RPO',
        'subtitle': 'Cetak Biru P1 Dieksekusi di P4: Proposed 99.9% Monthly SLA (43.2m), Arsip WAL, Hard Fencing exit 78, & Matriks Skenario Uji',
        'short_header': 'Pertemuan 1: Disaster Recovery Plan',
        'honest_status': 'Cetak Biru DRP Lengkap | Proposed 99.9% Monthly SLA (43.2m) vs RTO<=300s/RPO<=60s & Formula Teoretis 99.9975%',
    }, r2_md))

    # ==================================================================
    # LAPORAN 3 — PERTEMUAN 2: CONTAINERIZATION
    # ==================================================================
    r3_md = f"""# Laporan Pertemuan 2 — Containerization

**Proyek:** TEDUH Elastic Multi-Site Flash Sale E-Commerce (`teduh-multisite`, Revision 2)  
**Identitas Akademik:** Cloud Computing · Kelompok 1 (Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho) · Prodi Sistem Informasi · UIN Sunan Ampel Site S · Semester 5  
**NIM Anggota:** `[NIM Masing-Masing Anggota — Lengkapi Sebelum Penyerahan]`  
**Dosen Pengampu:** Pak Yasin (`[Nama Lengkap & Gelar Dosen]`)  
**Tanggal Kompilasi Teknis:** `26 November 2026` · **Tanggal Pengumpulan Resmi:** `[Tanggal Pengumpulan Resmi]`  

---

## 1. Realisasi Arsitektur ke Orkestrasi Docker Compose Multi-Site

Pertemuan 2 menerjemahkan rancangan Pertemuan 1 ke dalam definisi kontainer nyata di **`docker-compose.yml`** bersama manifes shard dinamis **`docker-compose.shards.generated.yml`**. Seluruh layanan berjalan di namespace proyek terisolasi **`teduh-multisite`** sehingga tidak menyentuh proyek lain di host (`rapid-mind` `6` kontainer dan `manajemen-kost` `4` kontainer tetap utuh pada status `exited`).

![Gambar 2.1 Topologi Kontainerisasi 31 Kontainer, 11 Jaringan Terisolasi, & Volume Persisten](../evidence/diagram_14_Ringkas_P2_Containerization.png)

*Topologi orkestrasi Docker Compose multi-situs (`31` kontainer default), jaringan app/data terpisah, dan volume persisten.*

## 2. Segmentasi `11` Jaringan Terisolasi & Inventaris `31` Kontainer

Setiap domain kegagalan dipisahkan melalui subnet bridge Docker (`11` segmen jaringan) sehingga uji isolasi maupun failover berjalan akurat tanpa kebocoran antar-proyek.

**Tabel 2.1 — Inventaris Resmi `31` Kontainer Panjang-Umur (Default `3` Shard)**

| Lapisan Layanan | Situs Site J | Situs Site S | Zona Recovery / Global | Jumlah Kontainer |
|---|---|---|---|---|
| **Reverse Proxy Publik & WAF** | — | — | `global-router` (`nginx:1.28-alpine`) | **`1` Kontainer** |
| **Ingress & Rate-Limit Per Situs** | `ingress-j` | `ingress-s` | — | **`2` Kontainer** |
| **Stateless Node.js API** | `backend-j` (`2` awal, `1–6`) | `backend-s` (`2` awal, `1–6`) | — | **`4` Kontainer** |
| **Pgpool-II 4.6.1 Router** | `pool-{{a,b,c}}-j` (`3` instans) | `pool-{{a,b,c}}-s` (`3` instans) | — | **`6` Kontainer** |
| **PostgreSQL 16 Shard** | `pg-a-j` (Pri), `pg-b-j` (Sync), `pg-c-j` (Pri) | `pg-a-s` (Sync), `pg-b-s` (Pri), `pg-c-s` (Sync) | — | **`6` Kontainer** |
| **Redis Session + Sentinel** | `redis-session-j`, `redis-sentinel-j` | `redis-session-s`, `redis-sentinel-s` | `redis-sentinel-r` | **`5` Kontainer** |
| **Redis Catalog Cache** | `redis-cache-j` (`tmpfs`, `--requirepass`) | `redis-cache-s` (`tmpfs`, `--requirepass`) | — | **`2` Kontainer** |
| **MinIO + Nginx Edge CDN** | `minio-j`, `edge-j` | `minio-s`, `edge-s` | `asset-admin` (`profile: asset-ops`) | **`4` Kontainer** *(+1 on-demand)* |
| **Scheduled Recovery** | — | — | `recovery-backup` (`30s` dump) | **`1` Kontainer** |
| **TOTAL (`31` Kontainer)** | **`14` Kontainer** | **`14` Kontainer** | **`3` Kontainer** | **`31` Kontainer Aktif** |

### 2.1 Pembagian Data Shard & Alokasi CPU/RAM Shard di Docker, serta Histori Login Redis

1. **Pembagian Data & Resource CPU/RAM per Shard di Docker (`scripts/multisite/topology.cjs`):**
   - Seluruh data pembeli & transaksi dipartisi ke **`4.096` virtual bucket** (`buyer_bucket = (user_id * 37) % 4096`) pada tabel `users`, `orders`, `order_items`, `buyer_quota`, `buyer_buckets`, `key_buckets`, `key_bindings`, serta kuota stok produk `catalogSupply`. Pada konfigurasi default `3` shard: **Shard A** memegang `1.366` bucket (`Primary: Site J`, `Standby: Site S`), **Shard B** `1.365` bucket (`Primary: Site S`, `Standby: Site J`), dan **Shard C** `1.365` bucket (`Primary: Site J`, `Standby: Site S`).
   - **Alokasi CPU & RAM Kontainer Shard di Docker:** Setiap node PostgreSQL (`pg-{{a,b,c,d}}-{{j,s}}`) dibatasi **`mem_limit: 1024m`** (`TEDUH_PG_MEM_LIMIT`) dan secara default memakai **CPU host bersama (*shared host CPU* tanpa cap keras)** atau dapat dikunci eksplisit via `TEDUH_PG_CPUS` / `manifest.pgCpus` (`cpus: <N>` di `topology.cjs` baris 118–120). Setiap kontainer router `Pgpool-II` (`pool-{{a,b,c,d}}-{{j,s}}`) dialokasikan **`mem_limit: 256m`** dengan *shared host CPU*.
2. **Redis Sesi & Histori Login Pengguna (`backend/src/config/session-store.js`):**
   - Sesi login aktif disimpan sebagai `demo:session:<sha256(token)>` dengan `TTL = 3600s` (`SESSION_TTL_SECONDS`) di **Redis Session (`teduh-sessions`)** yang direplikasi `redis-session-j -> redis-session-s` dengan **Redis Sentinel (quorum 2/3)**.
   - Selain sesi aktif, setiap login pada `POST /api/session/demo-login` juga mencatat **histori login pengguna** (`user_id`, `name`, `site`, `at`) ke struktur list Redis **`demo:login_history`** (`LPUSH` + `LTRIM 0 199`) yang dapat diperiksa kapan saja melalui endpoint **`GET /api/session/history`**.

Cuplikan aktual **`docker-compose.yml`** memperlihatkan kebijakan *healthcheck* `/api/ready`, *graceful stop*, serta pengamanan Redis cache dengan kata sandi (`--requirepass`):

```yaml
x-backend-common: &backend-common
  build: ./backend
  image: teduh-backend:multisite
  stop_grace_period: 12s
  restart: "no"
  healthcheck:
    test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:3000/api/ready').then(r=>{{if(!r.ok)process.exit(1)}}).catch(()=>process.exit(1))"]
    interval: 3s
    timeout: 2s
    retries: 20
```

## 3. Orkestrasi Sharding PostgreSQL, Pgpool-II Dynamic Split, & Penguatan Keamanan

Setiap situs terhubung ke `3` kontainer Pgpool-II (`process_management_mode = 'dynamic'`, `num_init_children = 64`, `min_spare_children = 12`, `max_spare_children = 24`, `max_pool = 2` pada `infra/pgpool/entrypoint.sh`) yang mengarahkan penulisan ke Primary shard dan pembacaan katalog ke Sync Standby terdekat. Di sisi Node.js (`backend/src/api/multisite-shard-router.js`), pemetaan dilakukan `O(1)` tanpa kueri ke tabel pusat (sedangkan pada `docker-compose.yml` & `.env.multisite.example`, nilai pool baku di-override menjadi `writer=10`, `key=8`, `catalog=6`):

```javascript
const writerMax = Number(process.env.MULTISITE_WRITER_POOL_MAX || 6);
const keyMax = Number(process.env.MULTISITE_KEY_POOL_MAX || 4);
const catalogMax = Number(process.env.MULTISITE_CATALOG_POOL_MAX || 4);

function buyerBucketOf(buyerId, m = loadManifest()) {{
  const n = Number(buyerId);
  if (!Number.isSafeInteger(n) || n <= 0) throw new CheckoutError(400, 'INVALID_USER');
  return (n * 37) % bucketCountOf(m); // Afinitas O(1) pembeli -> shard pemilik
}}

function keyBucketOf(rawUuid, m = loadManifest()) {{
  const norm = String(rawUuid || '').trim().toLowerCase();
  const digest = createHash('sha256').update(norm).digest();
  return digest.readUInt32BE(0) % bucketCountOf(m); // Partisi global Idempotency-Key
}}
```

- **Penguatan Keamanan Kontainer & Edge (`global-router`, `ingress-{{j,s}}`, & `backend-{{j,s}}`):** `global-router` menjalankan penyaringan WAF (blokir scanner UA & pola SQLi/XSS/path traversal) dan endpoint *honeypot* dengan keluaran `403 JSON` serta log `SECURITY_EVENT` ke `stderr`, sekaligus meneruskan `X-Forwarded-For $remote_addr` & `X-Real-IP $remote_addr` agar anti-spoofing. `ingress-{{j,s}}` menerapkan `set_real_ip_from` + `limit_req` per IP asli pembeli. Di sisi backend, `AUTH_SECRET` wajib diset seragam, `/api/admin/*` dilindungi `X-Monitor-Token` (`MONITOR_OPERATOR_TOKEN`), koneksi DB memakai user *least-privilege* `teduh_app` (`FLASH_APP_DB_USER`), `redis-cache-{{j,s}}` diproteksi `--requirepass`, serta *circuit breaker* (`CIRCUIT_BREAKER_POOL_THRESHOLD=5`) dan batas pembayaran `PAYMENT_TIMEOUT_SECONDS=300` (`EXPIRED`) diaktifkan.

## 4. Verifikasi Kontainer, Integritas Atomik, Sesi Redis Sentinel, & Runtime Final

**Tabel 2.2 — Hasil Terukur Uji Fungsional Kontainer & Integritas Storefront**

| Aspek Pengujian | Skenario yang Dijalankan | Hasil Faktual Tercatat | Status |
|---|---|---|---|
| **Pgpool Read/Write Split & Failover** | Cek alamat server tujuan `teduh-catalog` vs `teduh-writer` + uji failover standby + burst `60` klien | **`15/15` kueri katalog ke Standby**, **`15/15` kueri writer ke Primary**; seluruh shard berstatus `streaming/sync`; `pcp_attach_node` pulih bersih; `0` error burst | **PASS** |
| **Checkout Atomik & Idempotensi** | `10` retry paralel memakai `Idempotency-Key` sama, konflik lintas pembeli/shard, batas kuota user, & balapan unit terakhir | Retry menghasilkan **`{c4['retryConcurrency']['created']}` `201 CREATED` + `{c4['retryConcurrency']['duplicates']}` `200 DUPLICATE`** (`{c4['retryConcurrency']['orderId']}`); seluruh konflik `409` tepat; konservasi penuh **`940` unit (`0` oversell)** | **PASS** |
| **Redis Sentinel HA & Cache Stampede** | Henti mendadak 1 backend, henti master `redis-session-j`, & `20` request katalog paralel saat cache kosong | **`0` putus sesi** (`teduh-sessions`, kuorum `3/3` Sentinel failover **`{c5['sentinelSessionFailover']['failoverMs']:,} ms`**); `1` SQL MISS + `19` hit terkoalesensi; mode `BYPASS` aktif saat Redis cache dimatikan | **PASS** |
| **Startup Daemon, Chrome E2E, & Audit Akhir** | Pengaktifan baku `stack.cjs up` (`31` kontainer sehat + peluncur daemon persisten Windows), unit test, Chrome E2E `:8080`, & audit SQL final | **`31/31` kontainer `(healthy)`**, **`dbScalerDaemon.running: true` (PID `{c13_d['pid']}`)**, unit test **`13 pass / 2 skipped`**, Chrome E2E **`PASS`**, `orders={c13['postE2EStats']['orders']}, spendable={c13['postE2EStats']['spendableTotal']}, sold={c13['postE2EStats']['soldTotal']}, mismatches=0`, backup terjadwal terverifikasi `3` shard, **`10/10` kontainer terlindung `exited` utuh** | **PASS** |

- **Alur Startup & Shutdown Terkendali (`scripts/multisite/stack.cjs`):** Perintah `node scripts/multisite/stack.cjs up` memvalidasi topologi `3` shard, mengangkat `31` kontainer dengan gate `--wait`, lalu meluncurkan daemon kontroler via `Invoke-CimMethod Win32_Process Create` agar tetap berjalan lintas subshell bersama pembersihan *stale PID* dan blokir instans ganda.

## 5. Bukti Antarmuka Nyata Storefront & Dashboard Monitor (`:8080`)

![Gambar 2.2 Storefront TEDUH Tampilan Desktop Memuat 8 Produk & URL Aset CDN](../evidence/ui_desktop_storefront.png)

![Gambar 2.3 Storefront TEDUH Responsif Mobile Mempertahankan Tata Letak Katalog & Keranjang](../evidence/ui_mobile_storefront.png)

![Gambar 2.4 Modal Checkout Alamat Snapshot Read-Only & Simulasi Pembayaran](../evidence/ui_checkout_modal.png)

![Gambar 2.5 Bukti Pembayaran UUID Ter-namespace Shard Pasca Konfirmasi 201 CREATED](../evidence/ui_invoice_receipt.png)

![Gambar 2.6 Dashboard Observabilitas Multi-Site Realtime Per Shard, Sesi & Status DR](../evidence/ui_monitor_dashboard.png)
"""
    reports.append(('03_P2_Containerization', {
        'meeting_label': 'Pertemuan 2 — Containerization',
        'title': 'Containerization Docker Multi-Site, Sharding Database, dan Integritas Transaksional',
        'subtitle': 'Orkestrasi 31 Kontainer, 11 Segmen Jaringan, Pgpool-II Dynamic R/W Split, Redis Sentinel, & Verifikasi E2E',
        'short_header': 'Pertemuan 2: Containerization',
        'honest_status': 'Lulus Penuh (31/31 Kontainer Sehat, Chrome E2E PASS, 0 Oversell, Proyek Lain Utuh)',
    }, r3_md))

    # ==================================================================
    # LAPORAN 4 — PERTEMUAN 3: STRESS TESTING DAN AUTOSCALING
    # ==================================================================
    r4_md = f"""# Laporan Pertemuan 3 — Stress Testing dan Autoscaling

**Proyek:** TEDUH Elastic Multi-Site Flash Sale E-Commerce (`teduh-multisite`, Revision 2)  
**Identitas Akademik:** Cloud Computing · Kelompok 1 (Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho) · Prodi Sistem Informasi · UIN Sunan Ampel Site S · Semester 5  
**NIM Anggota:** `[NIM Masing-Masing Anggota — Lengkapi Sebelum Penyerahan]`  
**Dosen Pengampu:** Pak Yasin (`[Nama Lengkap & Gelar Dosen]`)  
**Tanggal Kompilasi Teknis:** `26 November 2026` · **Tanggal Pengumpulan Resmi:** `[Tanggal Pengumpulan Resmi]`  

---

## 1. Tujuan, Metodologi Transaksional Jujur, & Pemisahan Data/Control Plane

Laporan Pertemuan 3 menyajikan evaluasi menyeluruh terhadap **autoscaling stateless backend, optimasi jalur tulis database (pemisahan pool kunci + 1-RTT CTE), skalabilitas terkontrol `2 vs 3 vs 4` shard, daemon elastisitas otonom (`db-scaler.cjs`), tangga beban `10–1,000 VU` beserta telemetri komponen, pengujian empiris berskala 1 juta pengunjung/permintaan, serta pemodelan kapasitas bersyarat menuju 1.000.000 pengguna**.

Semua skenario beban dijalankan pada **`tests/multisite/multisite-bench.js`** dan **`tests/multisite/q1-million-bench.js`** dengan transaksi nyata (`POST /api/session/demo-login`, `GET /api/products`, `/assets/*`, dan `POST /api/flashsale/checkout` ber-header unik UUIDv4 `Idempotency-Key`), serta **memisahkan tegas latensi sukses `201 CREATED` (`coSucc p95`)** dari penolakan cepat bisnis (`409`) maupun replay (`200`), agar penolakan cepat tidak menyamarkan antrean tulis DB.

![Gambar 3.1 Pemisahan Data Plane (Nginx) dan Control Plane (Controller Host Eksternal) Pada Uji Beban](../evidence/diagram_15_Ringkas_P3_Autoscaling.png)

*Pemisahan data plane dan control plane, penyeimbang beban Nginx resolver 5 detik, serta kontroler elastisitas eksternal di host.*

## 2. Autoscaling Backend Stateless vs Database Write Bottleneck

Eksperimen membuktikan bahwa menskalakan container Express backend hanya menyelesaikan kemacetan apabila *bottleneck* terletak pada komputasi aplikasi:
1. **Beban CPU-Bound / Katalog (`40` konkuren):** Peningkatan `backend-j/s` dari **`2+2 -> 3+3`** menaikkan throughput **`+81,1%` RPS**, dan kontainer baru tersambung otomatis via Nginx `resolve valid=5s` tanpa memutus sesi Redis.
2. **Beban Saturasi Tulis Database (`1,000 VU`):** Saat *bottleneck* sudah berada pada kunci baris (*row lock*) dan antrean disk PostgreSQL, menaikkan replika backend `2+2 -> 3+3` **malah menurunkan order terkonfirmasi sebesar `-9,2%` (`5,900 -> 5,357` order)** karena memperbanyak antrean Pgpool dan *context switching* PostgreSQL.

## 3. Optimasi Write-Path & Eksperimen Terkontrol `2 vs 3 vs 4` Shard

Pemrofilan komponen membuktikan sumber latensi terbesar pada jalur *cross-shard* (~`66,7%` transaksi saat `3` shard) berasal dari 5 round-trip *key-binding* yang berebutan slot dengan pool penulis. Perbaikan arsitektur—memisahkan **`keyPools`** dari **`writerPools`** (pada uji baseline `4`/`6`, lalu pada konfigurasi Compose terkini di-tuning menjadi default `writer=10`, `key=8`, `catalog=6`) dan memadatkan prapengesahan menjadi **1-RTT CTE SQL**—memberikan lonjakan besar pada uji standar `500 VU` (`40/60` multi-item):

![Gambar 3.2 Pemrofilan Komponen & Kinerja Optimasi Write-Path vs Pra-Optimasi (500 VU)](../evidence/chart_6_r2_cand4a_profile.png)

- **Throughput `500 VU`:** Throughput jendela aktif k6 meningkat **`+21,32%`** (`187,39 -> 227,34` `conf/s`), sedangkan throughput *wall-clock* runner meningkat **`+22,18%`** (`{r2_pre['throughput']['confirmedPerSec']:.2f} -> {r2_4a['throughput']['confirmedPerSec']:.2f} conf/s`, `p95` membaik, **`0,00%` tech error**).
- **Pemangkasan Latensi Internal:** Waktu rata-rata transaksi **cross-shard** turun **`1,724,58 -> 926,00 ms`**, dan **same-shard** turun **`970,58 -> 508,62 ms`**.

Pada eksperimen terkontrol **`2 vs 3 vs 4` shard** (`500 VU`, stok awal `940` unit & workload identik), penambahan shard meredakan antrean lock per shard (*checkout p95* membaik pada variasi skala inkremental per shard: **`3,329,74 -> 3,121,69 -> 2,813,19 ms`**), tetapi **waktu `WAL fsync` disk justru memanjang (`2,91 -> 4,01 -> 4,67 ms/commit`; dan `3,11 -> 4,68 ms` pada variasi inkremental)** karena seluruh database masih berbagi **satu perangkat SSD fisik (`sdd`)**.

![Gambar 3.3 Perbandingan Skalabilitas Terkontrol 2, 3, dan 4 Shard (Anggaran Tetap vs Inkremental)](../evidence/chart_5_r1_shard_scaling.png)

## 4. Elastisitas Database Otonom (`db-scaler.cjs`)

Cuplikan kebijakan evaluasi multi-sinyal pada **`scripts/multisite/db-scaler.cjs`** (`baris 210–232`) menegaskan mengapa autoscaler DB TEDUH tidak pernah memicu skala sembarang dari 1 metrik CPU saja:

```javascript
const signalsHigh = [];
if (ag.maxCpuPct >= policy.dbCpuHighPct) signalsHigh.push(`db_cpu=${{ag.maxCpuPct}}%`);
if (ag.maxConnRatio >= policy.dbConnHighRatio) signalsHigh.push(`db_conn=${{ag.maxConnRatio}}`);
if (ag.totalOrdersPerSec >= policy.ordersPerSecHigh) signalsHigh.push(`orders_ps=${{ag.totalOrdersPerSec}}`);
if (ag.maxProbeMs >= policy.txLatencyHighMs) signalsHigh.push(`tx_lat=${{ag.maxProbeMs}}ms`);
if (ag.maxLockWaits >= policy.lockWaitHigh) signalsHigh.push(`locks=${{ag.maxLockWaits}}`);

let bottleneckType = 'NONE';
if (signalsHigh.length >= 2) bottleneckType = 'DB_SATURATION';
else if (ag.backendCpuMax >= policy.backendCpuHighPct && signalsHigh.length <= 1) bottleneckType = 'BACKEND_SATURATION';
else if (signalsHigh.length === 1 && signalsHigh[0].startsWith('db_cpu=')) bottleneckType = 'CPU_ONLY_NOT_DB_SCALE';

if (metrics.drActive) {{
  return {{ action: 'NONE', reason: 'DR_ACTIVE_OR_UNPROTECTED', bottleneckType, signalsHigh, nextHighStreak: 0, nextLowStreak: 0 }};
}}
```

### 4.1 Penanganan Data Saat Scale-Out & Pengembalian Data Saat Scale-In (`live-migration.cjs`)

- **Apakah data dihapus saat Scale-Out?** **Tidak hilang.** Ketika `rebalanceOnScaleOut` membuat **`Shard D`**, sistem terlebih dahulu **menyalin (*copy/upsert*)** seluruh data milik bucket yang dipindahkan (`users`, `orders`, `order_items`, `buyer_quota`, `buyer_buckets`, `key_buckets`, `key_bindings`, beserta alokasi stok produk) dari shard sumber (`A/B/C`) ke `Shard D`. Setelah data di `Shard D` terverifikasi dan `topology-manifest.json` memindahkan kepemilikan bucket ke `Shard D`, barulah baris lama bucket tersebut di shard sumber dibersihkan (`DELETE FROM ...`) agar tidak terjadi duplikasi data antar-shard.
- **Bagaimana mengembalikan datanya saat Scale-In?** Ketika beban turun dan `scaleInRetireShard` menonaktifkan `Shard D`, data di `Shard D` **tidak langsung dihapus**. Seluruh bucket, pesanan, kuota pembeli, dan sisa stok produk di `Shard D` **dimigrasikan kembali secara *live*** ke shard A/B/C terlebih dahulu, diverifikasi konservasi stok & jumlah order (`auditOk`), baru kemudian `Shard D` masuk status `retired` dan kontainernya dihentikan.

- **Operasional Daemon Persisten & Siklus Otomatis:** Peluncuran terpisah Windows (`win32_wmi_detached`) dilengkapi validasi command line PID, kunci eksekusi, dan penghentian bersih. Dalam verifikasi terpisah pada fixture skala, daemon eksternal PID `{v5['daemonLaunch']['pid']}` lulus pemeriksaan *stale-PID cleanup* & blokir ganda, otomatis mengeksekusi **`SCALE_OUT 3 -> 4`** saat beban live mencapai **`97,97%` DB CPU & `233,09` orders/detik** (`4.920` total order, `0` selisih stok), lalu otomatis **`SCALE_IN 4 -> 3`** saat jeda (`auditOk: true`). *(Saat runtime default aktif sekarang, `stack.cjs ps` menjaga PID **`{c13_d['pid']}`** terus berdetak `running: true`.)*

## 5. Tangga Konkurensi `10–1,000 VU`, Telemetri Komponen, & Penetapan Jujur `PARTIAL`

> [!IMPORTANT]
> **`200 VU` merupakan tingkat concurrency steady-state tertinggi yang telah diuji dan memenuhi target `<= 1.000 ms` pada workload checkout intensif (`40%` baca / `60%` checkout multi-item).** Angka tersebut bukanlah batas mutlak mesin ataupun jaminan kondisi *cold-start*. Sebaliknya, pada **1,000 VU tanpa pembatasan (unthrottled)**, uji dinyatakan **PARTIAL secara jujur** karena `coSucc p95` melewati ambang `1.000 ms` akibat saturasi disk tunggal `sdd`.

**Tabel 3.1 — Matriks Terukur Tangga Kinerja (`< 1 ms` LAN Lokal, `3` Shard)**

| Skenario Pengujian | Concurrency & Beban | K6 `conf/s` | Wall `conf/s` | `coSucc p95` (ms) | `cat p95` (ms) | Tech Err % | Status Gate (`<= 1,000 ms`) |
|---|---|---:|---:|---:|---:|---:|---|
| **Tangga `200 VU` (Hangat)** | `200 VU` (~`34,4s` hangat) | **`{l200['k6ConfPerSec']:.2f}`** | **`{l200['wallConfPerSec']:.2f}`** | **`{l200['coSuccessP95Ms']:.2f}`** | `{l200['catP95Ms']:.2f}` | **`0.00%`** | **LOLOS** (`8,285/8,484` = `97,65%`) |
| **Uji Ulang `200 VU` (Dingin Awal)** | `200 VU` (run dingin awal) | `{f1_200_r1['throughput']['k6ConfirmedPerSec']:.2f}` | `{f1_200_r1['throughput']['confirmedPerSec']:.2f}` | **`{f1_200_r1['latencyMs']['checkoutSuccess']['p95']:.2f}`** | `{f1_200_r1['latencyMs']['catalog']['p95']:.2f}` | `0.00%` | Ekor *cold-start* `> 1s` (`82,2%` CPU) |
| **Uji Ulang `200 VU` (Hangat Ulang)** | `200 VU` (2 run hangat ulang) | `213,28 / 220,95` | `203,35 / 214,19` | **`898,04 / 814,78`** | `24,8–33,6` | **`0.00%`** | **LOLOS HANGAT** (`7,371` & `7,681` order) |
| **Uji Batas `225 VU`** | `225 VU` / `30s` | `{q225['throughput']['k6ConfirmedPerSec']:.2f}` | `{q225['throughput']['confirmedPerSec']:.2f}` | **`{q225['latencyMs']['checkoutSuccess']['p95']:.2f}`** | `{q225['latencyMs']['catalog']['p95']:.2f}` | `0.00%` | **TIDAK LOLOS** (`> 1.000 ms`) |
| **Uji Batas `250 VU`** | `250 VU` / `30s` | `{q250['throughput']['k6ConfirmedPerSec']:.2f}` | `{q250['throughput']['confirmedPerSec']:.2f}` | **`{q250['latencyMs']['checkoutSuccess']['p95']:.2f}`** | `{q250['latencyMs']['catalog']['p95']:.2f}` | `0.00%` | **TIDAK LOLOS** (`> 1.000 ms`) |
| **Beban Baca Murni `1,000 VU`** | `1,000 VU` / `30s` (`100%` baca) | — (`{l_browse['rps']:.1f} rps`) | — | — | **`{l_browse['catP95Ms']:.2f}`** | `0.00%` | **LOLOS BACA** |
| **Uji Beban `1,000 VU` Campuran** | `1,000 VU` / `60s` (`40/60`) | **`{f1_b['k6ConfirmedPerSec']:.2f}`** | **`{f1_b['confirmedPerSec']:.2f}`** | **`{f1_l['checkoutSuccess']['p95']:.2f}`** | `{f1_l['catalog']['p95']:.2f}` | **`{f1_e['pct']:.2f}%`** | **`PARTIAL`** (`13,105/13,846 = 94,65% < 95%`, `auditOk: true`) |
| **Uji Ulang `1,000 VU` & Hot-Skew `80%`** | `1,000 VU` (ulang & skew `80%`) | `176,1–195,9` | `173,3–191,8` | `4,877–7,303` | `97,1–171,3` | `0,88–2,99%` | Sub-95% rasio konfirmasi (`673` `503` pada ulang; `1,471` tolak bisnis jujur pada skew) |
| **Balapan `50 vs 500` & Rate-Limit `429`** | Balapan `50` unit / `limit_req 429` | — / `{l_wr['k6ConfPerSec']:.2f}` | — | — / `{l_wr['checkoutSuccessP95Ms']:.2f}` | — / `{l_wr['catalogP95Ms']:.2f}` | `0%` / `37,02%` | Race: `{l_race['confirmedOrders']}` sukses / `{l_race['rejected409']}` `409` / `0` oversell; Rate-limit: `{l_wr['waitingRoom429Count']:,}` `429` (`{l_wr['admittedCreatedOrders']:,}` order) |

![Gambar 3.4 Tangga Konkurensi 10-1,000 VU & Penilaian Rate-Limiting Tepi](../evidence/chart_7_r3_ladder_waiting_room.png)

![Gambar 3.5 Telemetri Komponen: Penolakan Kandidat Lanjutan & Bukti Bottleneck SSD sdd](../evidence/chart_10_f1_telemetry_bottleneck.png)

Tiga kandidat optimasi lanjutan (penyesuaian pool tambahan, pengurangan round-trip parsial pada key shard, dan *group commit WAL*) **ditolak** karena memicu `3,72%` error atau menaikkan latensi lantai `200 VU` di atas `1.000 ms` (`1,038,5 ms` dan `1,207,3 ms`), sehingga konfigurasi dasar saat ini tetap dipertahankan.

- **Perlindungan Beban Tepi & Anti-Avalanche (WAF, Real-IP Rate Limit, & Circuit Breaker):** Pada konfigurasi terkini, `global-router` meneruskan `X-Forwarded-For $remote_addr` & `X-Real-IP $remote_addr` serta memblokir lalu lintas scanner/payload berbahaya via WAF sebelum menyentuh ingress. Di `site-ingress.conf.template`, `set_real_ip_from` memastikan `limit_req` (`RATE_LIMIT_CHECKOUT`, `RATE_LIMIT_LOGIN`, `RATE_LIMIT_API`) dihitung per IP asli pengguna, bukan terakumulasi pada IP tunggal `global-router`. Selain itu, backend menerapkan *circuit breaker* (`CIRCUIT_BREAKER_POOL_THRESHOLD=5`) yang langsung mengembalikan `503 Retry-After: 2` ketika pool DB jenuh guna mencegah *avalanche effect*.

## 6. Pengujian Empiris Skala 1 Juta & Audit Reproduksibilitas

Untuk membedakan secara jujur **eksekusi beban bervolume 1 juta** dari **pencapaian tepat 1.000.000 pengunjung dalam tenggat waktu keras (`600 s` / `20 menit`)** di atas satu host laptop, bagian ini menyandingkan pengujian awal dengan pengujian ulang teraudit:

![Gambar 3.6 Audit Reproduksibilitas Pengujian 1 Juta & Beban Operasional (3 -> 4 Shard Otonom)](../evidence/chart_11_q1_million_tests.png)

**Tabel 3.2 — Matriks Terukur Uji Skala 1 Juta, Beban Operasional, Stok `940`, & Commit-in-Doubt**

| Eksperimen Skala 1 Juta | Konfigurasi & Jadwal Kedatangan | Reqs (`RPS`) | Pengunjung Selesai (`Pre-Deadline`) vs Drop | `coSucc p95` / Err % | Pencapaian Target & Integritas |
|---|---|---|---|---|---|
| **`1M` HTTP Requests (Awal)** | `160 VU`, `70/20/5/5` (`{q1_t1['elapsedSec']:.2f}s`) | **`{q1_t1['k6HttpReqs']:,}`** (`{q1_t1['k6Rps']:,}/s`) | `{q1_t1['iterationsCompleted']:,}` iterasi; **`{q1_t1['checkoutCreated']:,}`** order; `0` drop | **`{q1_t1['latencyMs']['checkoutSuccess']['p95']} ms`** / `{q1_t1['techErrorPct']:.2f}%` | **Tercapai `1,05M` req**, `auditOk: true` |
| **`1M` Pengunjung Unik (Awal)** | `200 VU` unik (`1%` beli; `{q1_t2['elapsedSec']:.2f}s`) | **`{q1_t2['k6HttpReqs']:,}`** (`{q1_t2['k6Rps']:,}/s`) | `1.000.000` mulai / **`{q1_t2['visitorsCompleted']:,}` selesai** (`{q1_t2['visitorsFailed']}` fail) | **`{q1_t2['latencyMs']['checkoutSuccess']['p95']} ms`** / `0.00%` | Run awal tinggi; `42` `5xx`, `auditOk: true` |
| **`1M` Pengunjung Ulang (Batas `20m`)** | `200 VU`, ID deterministik (`{v4_t2['elapsedSec']:.1f}s`) | `{v4_t2['k6HttpReqs']:,}` (`{v4_t2['k6Rps']:.1f}/s`) | **`{v4_t2['visitorsCompleted']:,}` (`0` gagal, checksum partisi tepat)**; **`{v4_t2['droppedIterations']:,}` drop batas `20m`** | **`{v4_t2['latencyMs']['checkoutSuccess']['p95']} ms`** / **`0.00%`** | **PARTIAL (Variansi Host)** — bukti jujur batas `20m` |
| **Kedatangan `1,667/s` (Awal)** | `1,667/s × 600s` (`maxVUs=800`, tanpa backup) | `{q1_t3_ev['k6HttpReqs']:,}` (`{q1_t3_ev['k6Rps']:,}/s`) | `{q1_t3_ev['visitorsCompleted']:,}` / `1,000,200` jadwal (**`{q1_t3_ev['droppedIterations']:,}` drop**); `9,923` order | **`{q1_t3_ev['latencyMs']['checkoutSuccess']['p95']} ms`** / `0.00%` | Belum tembus penuh `1M/600s` (`99,21%`) |
| **Kedatangan Eksak `5.000/3s` (`1.000.000`)** | Tepat **`5,000/3s × 600s = 1,000,000`** (`maxVUs=1,100`) | `{v4_t3b['k6HttpReqs']:,}` (`{v4_t3b['k6Rps']:.1f}/s`) | **`{v4_t3b['preDeadlineCompleted']:,}` `<=600s`** (`{v4_t3b['visitorsCompleted']:,}` tot); **`{v4_t3b['droppedIterations']:,}` drop** | `2,539.85 ms` / `{v4_t3b['techErrorPct']}%` | **TIDAK capai `1M` dlm `600s`** (`auditOk: true`, `0` corrupt) |
| **Kedatangan `5.000/3s` + Backup & Scaler** | Sama (`5,000/3s × 600s`) + backup `30s` + daemon scaler | `{v4_t3o['k6HttpReqs']:,}` (`{v4_t3o['k6Rps']:.1f}/s`) | **`{v4_t3o['preDeadlineCompleted']:,}` `<=600s`**; `{v4_t3o['droppedIterations']:,}` drop; **`3,201` order** | `2,300.97 ms` / `{v4_t3o['techErrorPct']}%` | **Otonom `3->4`** (`789` order di shard baru, `3` dump `verified=4`) |
| **Lonjakan Overload `1,500 VU`** | Ramp `100->1,500->100 VU` (`{q1_t4_ov['elapsedSec']:.2f}s`) | `{q1_t4_ov['k6HttpReqs']:,}` | `19,714` HTTP / **`19,721` DB** (**`7` timeout commit-doubt**) | `5,700.26 ms` / `{q1_t4_ov['techErrorPct']}% -> 0%` | Degradasi terkendali + pulih drain, `auditOk: true` |
| **Stok Langka `940` (`600/s × 15s`)** | `600/s × 15s` ke pasokan kanonik **`940` unit** | `{v4_sc['k6HttpReqs']:,}` (`{v4_sc['k6Rps']:.1f}/s`) | **`{v4_sc['checkoutCreated']}` order sukses** + **`{v4_sc['bizRejects']}` tolak `409`** (`{v4_sc['bizSoldOut']}` `SOLD_OUT`, `{v4_sc['bizLocalStock']}` `LOCAL`) | `1,386.74 ms` / `{v4_sc['techErrorPct']}%` | **`0` oversell**, konfirmasi atomik stok langka |
| **Bukti Rekonsiliasi Commit-in-Doubt** | **`5/5` pemutusan paksa TCP `25 ms`** di tengah commit + retry UUID | `5` percobaan | **`5/5` ter-commit diam di DB (`+1`)** -> retry key sama membalas **`200 DUPLICATE`** | Idempoten eksak | **`100%` single-debit terjaga** (`0` kunci ganda) |

**Kesimpulan Jujur Uji 1 Juta:** Pengujian berulang membuktikan batas variansi host lokal dan saturasi antrean sehingga target eksak `1.000.000` pengunjung di bawah `600 detik` belum tercapai konsisten pada 1 laptop (`PARTIAL` dipertahankan). Sebaliknya, integritas database (`0` oversell pada stok langka `940`, **`5/5` rekonsiliasi commit-in-doubt**, dan **`SCALE_OUT 3->4` + backup terjadwal `30s`** di tengah beban) berjalan `100%` bersih (`auditOk: true`).

## 7. Model Kapasitas Bersyarat 1.000.000 Pengguna (`16 ms` WAN SyncRep)

![Gambar 3.7 Tangga Kualifikasi 16 ms WAN SyncRep & Pemodelan Cluster Berskala 1 Juta Pengguna](../evidence/chart_9_r5_wan_1m_model.png)

> [!CAUTION]
> **Keterbatasan Model Skala Penuh:** Angka sizing di bawah ini adalah **estimasi kapasitas bersyarat; belum divalidasi melalui deployment nyata pada skala tersebut**. Uji `100 VU` @ `16 ms` WAN baru berjalan `1` kali (*single-trial*), kapasitas login `150 req/s/backend` adalah asumsi analitik, dan tanpa arsitektur berbasis *cell* + PgBouncer di depan lapisan pooling, membuka `3` `pg.Pool` per shard per backend akan melampaui batas koneksi Pgpool (`num_init_children = 64`).

Dengan menyuntikkan RTT WAN realistis **`16 ms` pada replikasi sinkron**, jangkar teruji sub-1-detik berada pada **`20 VU` (`35,82 conf/s`, `coSucc p95 = 163,29 ms <= 1,000 ms`, `0,00%` error)** atau **`9,55 confirmed orders/detik/shard`** (utilisasi aman `80%` & margin `1,30×`):

**Tabel 3.3 — Estimasi Bersyarat Kebutuhan Cluster Menuju 1.000.000 Pengguna**

| Skenario Populasi `1.000.000` | Beban Puncak Asumsi | Estimasi Shard Wajib (`@9,55/s`) | Estimasi Backend Total (`J+S`) | Min Buket Power-of-2 Usulan | Catatan & Kondisi Implementasi |
|---|---|---|---|---|---|
| **1M Pengunjung Event `10` Menit** | `{f2_d1['peakWritesPerSec']:,}` conf/s (`{f2_d1['readsPerSec']:,}` read/s) | **`{f2_s1['shardsRequired']:,}`** (`[69, 152]`) | **`{f2_s1['expressBackendsTotal']:,}`** (`30+30`) | **`{f2_s1['virtualBucketCount']:,}`** | Estimasi bersyarat; perlu multi-node NVMe terpisah & *upstream proxy multiplexing*. |
| **1M Concurrent + Proposed Waiting Room** | **`{f2_d2['peakWritesPerSec']:,}`** conf/s (cap token edge) | **`{f2_s2['shardsRequired']:,}`** (`[138, 304]`) | **`{f2_s2['expressBackendsTotal']:,}`** (`215+215`) | **`{f2_s2['virtualBucketCount']:,}`** | **Catatan:** `limit_req` (`429`) pada Nginx saat ini hanyalah rate-limiter, *belum* FIFO *waiting room* penuh. |
| **1M Concurrent Tanpa Batas (`5s` pacing)** | `{f2_d3['peakWritesPerSec']:,}` conf/s | **`{f2_s3['shardsRequired']:,}`** (`[2.831, 6.639]`) | **`{f2_s3['expressBackendsTotal']:,}`** (`472+472`) | **`{f2_s3['virtualBucketCount']:,}`** | Memicu `{f2_s3['poolInstantiationFormula']['totalPoolObjectsCluster']:,}` objek `pg.Pool` tanpa *cell routing* -> rancangan bersyarat. |
| **1M Bot Agresif (`0,25s` think time)** | `{f2_d4['peakWritesPerSec']:,}` conf/s | **`{f2_s4['shardsRequired']:,}`** (`[34.935, 89.610]`) | **`{f2_s4['expressBackendsTotal']:,}`** (`4.057+4.057`) | **`{f2_s4['virtualBucketCount']:,}`** | Tidak layak secara ekonomis -> membuktikan perlunya *Edge WAF, Rate-Limit, & Waiting Room*. |
"""
    reports.append(('04_P3_Stress_Testing_dan_Autoscaling', {
        'meeting_label': 'Pertemuan 3 — Stress Testing dan Autoscaling',
        'title': 'Stress Testing, Autoscaling Elastis, Pengujian 1 Juta Pengunjung, dan Model Kapasitas Bersyarat',
        'subtitle': 'Optimasi Write-Path (+22.2%), Eksperimen 2-4 Shard, db-scaler 3<->4, Tangga 200-1,000 VU (PARTIAL Jujur), Uji 1M, & Jangkar 16ms WAN',
        'short_header': 'Pertemuan 3: Stress Testing & Autoscaling',
        'honest_status': 'Skalabilitas, Optimasi Pool, & Model 16ms WAN PASS | Beban 1,000 VU & Target Eksak 1M/600s Jujur PARTIAL (Sub-1s Teruji 200 VU)',
    }, r4_md))

    # ==================================================================
    # LAPORAN 5 — PERTEMUAN 4: DISASTER RECOVERY TEST DAN RESTORE
    # ==================================================================
    r5_md = f"""# Laporan Pertemuan 4 — Disaster Recovery Test dan Restore

**Proyek:** TEDUH Elastic Multi-Site Flash Sale E-Commerce (`teduh-multisite`, Revision 2)  
**Identitas Akademik:** Cloud Computing · Kelompok 1 (Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho) · Prodi Sistem Informasi · UIN Sunan Ampel Site S · Semester 5  
**NIM Anggota:** `[NIM Masing-Masing Anggota — Lengkapi Sebelum Penyerahan]`  
**Dosen Pengampu:** Pak Yasin (`[Nama Lengkap & Gelar Dosen]`)  
**Tanggal Kompilasi Teknis:** `26 November 2026` · **Tanggal Pengumpulan Resmi:** `[Tanggal Pengumpulan Resmi]`  

---

## 1. Eksekusi Empiris Cetak Biru DRP Pertemuan 1 (`02_P1_Disaster_Recovery_Plan`)

Laporan Pertemuan 4 ini membuktikan secara langsung di atas kontainer Docker setiap skenario dan target pemulihan yang dirancang dalam **`02_P1_Disaster_Recovery_Plan.docx`** di lingkungan uji terisolasi **`teduh-ms-r4`** (dan failover situs pada `teduh-multisite`). Setelah verifikasi selesai, namespace uji sementara dibersihkan tuntas sedangkan tumpukan operasional `teduh-multisite` beserta **`10/10` kontainer proyek terlindung dan kedua cadangan `.dump` di `backups/` terbukti utuh 100%**.

![Gambar 4.1 Alur Backup Fisik/Logis, Arsip WAL Kontinu, Fencing & Rekonsiliasi ACK](../evidence/diagram_16_Ringkas_P4_Disaster_Recovery.png)

*Backup fisik dan logis, arsip WAL kontinu, fencing anti split-brain, pemulihan ke volume kosong, dan rekonsiliasi pengakuan transaksi.*

## 2. State Machine Kegagalan Situs Penuh, Hard Fencing (`exit 78`), & `pg_rewind`

Untuk menjawab masalah kritis *split-brain* ketika situs yang padam kembali menyala, **`ha-coordinator.cjs`** dan **`backup-manager.cjs`** mengeksekusi transaksi koordinasi terkunci (**`topology.lock`**): menulis pagar **`.fenced` (`exit code 78`)** sebelum mempromosikan Sync Standby di situs hidup, lalu mewajibkan **`pg_rewind`** terhadap timeline baru sebelum situs lama boleh di-*attach* ulang sebagai Sync Standby via PCP.

Berikut cuplikan implementasi otentik dari **`scripts/multisite/backup-manager.cjs`** (`baris 51–76`) yang membangun cut fisik + logis beserta penanda LSN, System Identifier, dan SHA-256 checksum ke Zona Recovery:

```javascript
const preState = sqlSingle(
  ctx,
  pSvc,
  `SELECT system_identifier::text || '|' || pg_current_wal_lsn()::text || '|' || (SELECT count(*)::bigint FROM orders)
   FROM pg_control_system()`,
);
runBackupContainerExec(
  ctx,
  `PGPASSWORD="$PGPASSWORD" pg_basebackup -h "${{pSvc}}" -U postgres -D "${{shardContDir}}/base" -Ft -z -X fetch -c fast -l "${{cutId}}-${{s.id}}" && ` +
  `PGPASSWORD="$PGPASSWORD" pg_dump -h "${{pSvc}}" -U postgres -d flashsale_db -Fc -f "${{shardContDir}}/logical.dump"`,
  180000,
);
```

## 3. Uji Pemulihan Total Dual-Site & Kontrol Negatif Wajib Tanpa WAL

![Gambar 4.2 Perbandingan Terukur RTO Seluruh Skenario DR & Kontras RPO Kontrol Negatif Tanpa WAL](../evidence/chart_8_r4_dr_complete.png)

**Tabel 4.1 — Matriks Terukur Skenario Disaster Recovery & Linimasa Kejadian**

| Skenario Pengujian | Gangguan yang Disuntikkan & Cakupan Situs | Linimasa Terukur (`T0 -> Pulih -> Protected`) | RTO / RPO Terukur | Integritas Data & Verifikasi ACK |
|---|---|---|---|---|
| **Henti Penuh Situs Site J** | Seluruh kontainer situs Site J dimatikan saat checkout aktif berjalan | `T0` Stop -> Promosi + Fencing **`43,627 ms` (`43,6s`)** -> `pg_rewind` failback **`101,587 ms`** -> `PROTECTED` | **RTO `43,6s`**, **RPO `0s`** | `3` order saat degraded + `2` saat protected, `0` order hilang, `113` entri jurnal, **`.fenced exit 78 PASS`**. |
| **Henti Penuh Situs Site S** | Seluruh kontainer situs Site S dimatikan simetris | `T0` Stop -> Failover ke Site J **`37,423 ms` (`37,4s`)** -> `pg_rewind` failback **`78,945 ms`** -> `PROTECTED` | **RTO `37,4s`**, **RPO `0s`** | Membuktikan simetri penuh dua arah Site J <-> Site S. |
| **Kegagalan Semua Backend Site J** | Semua container Express di Site J (`backend-j-1/2`) dimatikan serentak saat trafik | `T0` Kill -> Global Router reroute -> **`{sc_allbe['rtoSeconds']}s`** pulih | **RTO `{sc_allbe['rtoSeconds']}s`**, `0` lost (`{sc_allbe['ackedVerified']}/{sc_allbe['ackedVerified']}`) | **`{sc_allbe['ackedVerified']}/{sc_allbe['ackedVerified']}`** full-snapshot ACK utuh (`{sc_allbe['mismatches']}` mismatch), sesi Redis tetap valid. |
| **Isolasi Jaringan & Uji Split-Brain** | Pemutusan **`{sc_net['disconnectedEdgesCount']}` titik jaringan** + percobaan boot primary terpartisi | `T0` Cut -> Fence & promosi **`{sc_net['failoverRtoSec']}s`** -> Boot ditolak **`exit {sc_net['fencedOldPrimaryExitCode']}`** -> Rejoin `pg_rewind` | **RTO `{sc_net['failoverRtoSec']}s`**, `0` lost (`{sc_net['ackedVerified']}/{sc_net['ackedVerified']}`) | **`{sc_net['ackedVerified']}/{sc_net['ackedVerified']}`** full-snapshot ACK terverifikasi utuh (`0` mismatch), `0` split-brain write. |
| **Crash Koordinator Saat Migrasi** | Kill koordinator tepat pada fase `sync_init` dan `drained_buckets` | Crash -> Baca journal + `topology.lock` -> Lanjutkan state aman | Pulih Otomatis | `auditOk: true`, `3` shard akhir sehat, konservasi stok `0` selisih setelah resume. |
| **Restore Dari Backup Terjadwal `30s`** | Pulihkan ke volume bersih langsung dari `.dump` terjadwal `30s` (`{sc_sched['scheduleId']}/a.dump`) | `T0` Wipe shard -> `pg_restore` -> Verifikasi payload penuh **`{sc_sched['rtoSeconds']}s`** | **RTO `{sc_sched['rtoSeconds']}s`** | **`{sc_sched['shardAAcksVerified']}/{sc_sched['preDestroyShardAOrders']}`** full-snapshot ACK shard kembali utuh (`0` missing, `{sc_sched['mismatches']}` mismatch). |
| **Pemusnahan Pasangan Shard + WAL Replay** | Pemusnahan kedua salinan shard + rebuild `basebackup` + **WAL replay ON** | `T0` Destroy Pair -> Basebackup + WAL replay -> **`{sc_pair['rtoSeconds']}s`** pulih | **RTO `{sc_pair['rtoSeconds']}s`**, `0` lost (**bound `{sc_pair['temporalRpoBoundSeconds']}s`**) | `{sc_pair['preCutShardAVerified']}` pre-cut + `1` post-cut WAL order `{sc_pair['postCutOrderId']}` utuh (`0` mismatch) (**Kontras Positif**). |
| **Kontrol Negatif Tanpa WAL Replay** | Pemusnahan kedua salinan shard + restore cut **tanpa WAL replay** | `T0` Destroy Pair -> Restore cut saja -> **`85s`** -> Hilang transaksi pasca-cut (**`117s`**) | RTO `85s`, **RPO `117s > 60s (FAIL)`** | **Dipertahankan jujur sebagai Kontrol Negatif**: membuktikan snapshot tanpa `/recovery-wal` melanggar SLA `RPO <= 60s`. |
| **Pemusnahan Total Dual-Site (Siklus 1)** | `rm -f` **`27` kontainer & `14` volume** (semua DB, MinIO, Redis, Ingress J+S) | Cut `{sc_full1['cutAgeAtT0Seconds']}s` sblm `T0` -> Infra `{sc_full1['infraRestoreSeconds']}s` -> DB+WAL `{sc_full1['dbRestoreSeconds']}s` -> Service **`{sc_full1['serviceRtoExactSeconds']}s`** -> BizOp `{sc_full1['firstBusinessOpSeconds']}s` | **RTO `{sc_full1['serviceRtoExactSeconds']}s`**, `0` lost (**bound `{sc_full1['temporalRpoBoundSeconds']}s`**) | **`{sc_full1['preCutOrdersVerified']:,}` pre-cut + `{sc_full1['postCutWalOrdersRecovered']}` post-cut WAL = `{sc_full1['totalRecoveredBeforeReplay']:,}`** full-snapshot ACKs **pra-replay** (`0` missing/`0` mismatch/`0` dup/`0` unaccounted, `200 DUPLICATE`, MinIO `28/28`). |
| **Pemusnahan Total Dual-Site (Siklus 2)** | Pengulangan independen kedua pemusnahan total **`27` kontainer & `14` volume** J+S | Cut `{sc_full2['cutAgeAtT0Seconds']}s` sblm `T0` -> Infra `{sc_full2['infraRestoreSeconds']}s` -> DB+WAL `{sc_full2['dbRestoreSeconds']}s` -> Service **`{sc_full2['serviceRtoExactSeconds']}s`** -> BizOp `{sc_full2['firstBusinessOpSeconds']}s` | **RTO `{sc_full2['serviceRtoExactSeconds']}s`**, `0` lost (**bound `{sc_full2['temporalRpoBoundSeconds']}s`**) | **`{sc_full2['preCutOrdersVerified']:,}` pre-cut + `{sc_full2['postCutWalOrdersRecovered']}` post-cut WAL = `{sc_full2['totalRecoveredBeforeReplay']:,}`** full-snapshot ACKs **pra-replay** (`0` missing/`0` mismatch/`0` dup/`0` unaccounted, `200 DUPLICATE`, `auditBeforeReplayOk: true`). |

## 4. Transparansi Audit Pra-Replay & Pelaporan Jujur RPO

> [!IMPORTANT]
> **Transparansi Audit Teknik:**
> Untuk menjamin tidak ada kepalsuan verifikasi pemulihan, skrip verifikator diperketat pada tiga aspek utama:
> 1. **Perbandingan Full-Snapshot Pra-Replay (`scripts/dr-ack-audit.cjs`):** Seluruh **`2.613`** pesanan (`Siklus 1`) dan **`3.107`** pesanan (`Siklus 2`) dibangun dari respons HTTP `201 CREATED` nyata, diaudit ketat *sebelum* replay `200 DUPLICATE` pertama kali dijalankan (`user_id`, `product_id`, `qty`, total harga, kunci duplikat), dan dilindungi `12/12` uji regresi + `5/5` self-test injeksi korup.
> 2. **Ekspor Ledger Eksternal NDJSON:** Mencatat `acks-all`, `acks-pre-cut`, `acks-post-cut`, `acks-uncertain`, `acks-rejected`, dan `acks-uncommitted` (`41` percobaan *in-flight* saat simulasi kill awal terekam bersih dengan `0` baris tak terjelaskan di DB).
> 3. **Pelaporan Jujur RPO & Fase RTO:** Pengisian statis `RPO = 0` dihilangkan dan diganti batas atas terukur antara ACK terakhir pra-`T0` dengan detik injeksi `T0` (**`17,02 s` pada Siklus 1** dan **`11,79 s` pada Siklus 2**; `0` kehilangan terobservasi), plus pemecahan RTO per fase (`Infra`, `DB+WAL`, `Service Up`, `First Biz Op`).

Selain matriks inti di atas, pengujian komponen mengonfirmasi bahwa matinya satu Pgpool tidak memicu failover DB palsu, matinya kedua cache katalog mengalihkan `/api/products` ke header aman **`X-Catalog-Cache: BYPASS`**, restart `global-router` pulih dalam **`2.693 ms`**, serta percobaan ulang transaksi *commit-doubt* tetap menghasilkan **`200 DUPLICATE`** pada nomor struk asli (`1000000000340`). Untuk menjaga keselarasan dengan konfigurasi keamanan terkini, skrip koordinator & verifikasi DR kini menyertakan header `X-Monitor-Token` (`MONITOR_OPERATOR_TOKEN`) saat memanggil `/api/admin/*`, sementara pemulihan total dari nol menyertakan `AUTH_SECRET`, `FLASH_CACHE_REDIS_PASSWORD`, dan peran DB `teduh_app`.

### 4.1 Bukti Backup Terjadwal Otomatis (`30s`, Retensi `4`) & Verifikasi Failover Fisik 2-Host (`teduh-2host`)

1. **Verifikasi Empiris Backup Terjadwal (`recovery-backup`):**
   - Inspeksi langsung direktori `.multisite-recovery/teduh-multisite/scheduled/` membuktikan kontainer `recovery-backup` membentuk snapshot berkala setiap `~30 detik` (`a.dump`, `b.dump`, `c.dump`, `schedule-meta.json`) dengan kebijakan **retensi *sliding window* `4` folder** agar kapasitas disk tetap terkendali.
   - Berkas `latest.json` (`sched-20261207T020829Z`) mencatat `intervalSec: 30`, `retention: 4`, `activeBackedUp: 3`, `verified: 3`, `skippedOrFailed: 0`, serta `tocEntries: 91`, digest `sha256`, dan `lastArchivedWal` pada setiap shard (`a`, `b`, `c`).
   - Pada mekanisme failover 1 situs, sistem **tidak menunggu proses restore backup** karena transaksi `201 CREATED` telah dijamin oleh replikasi sinkron `SyncRep FIRST 1` (`PROTECTED`); sementara backup terjadwal `30s` bersama `/recovery-wal` berperan sebagai jaring pengaman apabila kedua salinan situs rusak serentak.
2. **Validasi Lintas 2 Perangkat Fisik (`teduh-2host`):**
   - Topologi 2-laptop (`Mesin 1 / Site J` dan `Mesin 2 / Site S + global-router + recovery-backup`) terhubung melalui *ambassador* `alpine/socat` pada subnet terisolasi `10.88.1.0/24`–`10.88.11.0/24`, dengan kedua endpoint `/_site/site-j/api/health` dan `/_site/site-s/api/health` terverifikasi menjawab **`200 {{ writable: true }}`**.
   - Uji failover fisik penuh (menghentikan seluruh layanan `Site J` di Mesin 1, mempromosikan `pg-a-s` & `pg-c-s` via `pg_ctl promote`, melepas `synchronous_standby_names` pada `pg-b-s`, mempromosikan `redis-session-s` pada `10.88.10.12`, serta memperbarui `topology-manifest.json` & `pool-a/c-s`) berjalan sukses dengan sesi login dan seluruh pesanan pra-padam tetap utuh (**`0` data hilang**).

### 4.2 Dokumentasi Video Demonstrasi Failover (YouTube)

- **Link Video Demo Failover Fisik 2-Host (Poin 5):** `https://youtu.be/<ISI_LINK_VIDEO_FAILOVER_ANDA>` *(unggah rekaman demo failover Poin 5 ke YouTube lalu tempelkan URL-nya di sini sebelum penyerahan final).*

## 5. Tangkapan Layar Verifikasi Failover & Pemulihan Langsung di Browser

![Gambar 4.3 Pra-Padam: Seluruh Shard PROTECTED streaming|sync Antara Site J dan Site S](../evidence/dr_01_protected_pre_outage.png)

![Gambar 4.4 Saat Insiden Site J Padam Total (DEGRADED): Site S Mengambil Alih Seluruh Trafik, Sesi & Aset](../evidence/dr_02_site-j_outage_degraded.png)

![Gambar 4.5 Pasca Failback: pg_rewind Berhasil & Seluruh Shard Kembali Ke Status PROTECTED](../evidence/dr_03_post_recovery_protected.png)
"""
    reports.append(('05_P4_Disaster_Recovery_Test_dan_Restore', {
        'meeting_label': 'Pertemuan 4 — Disaster Recovery Test dan Restore',
        'title': 'Pengujian Empiris Disaster Recovery, Hard Fencing Split-Brain, dan Restore Total Dual-Site',
        'subtitle': 'Eksekusi Skenario Failover Simetris, Isolasi Jaringan (exit 78), Pemulihan Dual-Site (175.1s/183.8s, 0 Lost ACKs) vs Kontrol Negatif Tanpa WAL',
        'short_header': 'Pertemuan 4: DR Test & Restore',
        'honest_status': 'Lulus Uji Ketat DR (RTO 37.4s-183.8s <= 300s, 0 Acked Loss Pra-Replay; Kontrol Negatif Tanpa WAL 117s FAIL Preserved)',
    }, r5_md))

    # ==================================================================
    # LAPORAN 6 — PERTEMUAN 5: CONTENT DELIVERY NETWORK (CDN)
    # ==================================================================
    r6_md = f"""# Laporan Pertemuan 5 — Content Delivery Network (CDN)

**Proyek:** TEDUH Elastic Multi-Site Flash Sale E-Commerce (`teduh-multisite`, Revision 2)  
**Identitas Akademik:** Cloud Computing · Kelompok 1 (Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho) · Prodi Sistem Informasi · UIN Sunan Ampel Site S · Semester 5  
**NIM Anggota:** `[NIM Masing-Masing Anggota — Lengkapi Sebelum Penyerahan]`  
**Dosen Pengampu:** Pak Yasin (`[Nama Lengkap & Gelar Dosen]`)  
**Tanggal Kompilasi Teknis:** `26 November 2026` · **Tanggal Pengumpulan Resmi:** `[Tanggal Pengumpulan Resmi]`  

---

## 1. Peran Lapisan CDN & Penempatan dalam Arsitektur Sistem

Laporan ini merupakan laporan resmi **Pertemuan 5 — Content Delivery Network (CDN)**. Menjawab evaluasi perkuliahan **Pak Yasin** mengenai cara kerja backend API terhadap layanan CDN, arsitektur TEDUH secara eksplisit **memisahkan metadata katalog JSON dari pengiriman byte biner gambar produk maupun berkas bundel statis**:
- Pada jalur API **`GET /api/products`**, server Express **hanya** merakit JSON ringan berisi harga, sisa hak stok agregat, dan **URL relatif berversi** (`/assets/product-images/*.webp`, `/assets/branding/logo-v1.svg`, `/assets/banners/sale-v1.webp`). Server backend dan PostgreSQL **sama sekali tidak pernah membaca atau mem-proksi byte gambar dari disk pada jalur reguler**.
- Browser klien selanjutnya mengambil URL `/assets/...` tersebut pada **origin HTTP yang sama (`:8080`)**, lalu `global-router` (setelah melewati pemeriksaan **WAF ringan & Honeypot** di tepi terluar yang memblokir UA scanner dan payload berbahaya dengan `403 JSON` sebelum menyentuh situs) dan **`ingress-{{j,s}}`** membelokkannya menuju lapisan **`edge-{{j,s}}` (Nginx Cache LRU)** yang ditopang dua penyimpanan objek independen **`minio-j` & `minio-s`**. Sementara itu, cache metadata katalog di `redis-cache-{{j,s}}` kini turut diamankan menggunakan kata sandi (`FLASH_CACHE_REDIS_PASSWORD`).

![Gambar 5.1 Pemisahan Jalur API dan Aset, Dual-Origin MinIO, Dua Edge Cache & Fallback Express](../evidence/diagram_17_Ringkas_P5_CDN.png)

*Pemisahan `/api/` dan `/assets/`, dual-origin object storage MinIO, dua edge cache Nginx LRU, serta fallback darurat ke Express.*

## 2. Alur Dual-Origin Object Storage MinIO (`SHA-256`) & Edge Caching Layer

1. **Publikasi Kembar & Manifest Kriptografis:** Layanan manajemen **`asset-admin`** mengunggah seluruh **`{c13['minioAssetCount']['manifest']}` aset statis** (gambar WebP produk, logo SVG, banner, serta bundel JS/CSS bertanda hash 16-hex) secara sinkron ke **`minio-j` (Site J)** dan **`minio-s` (Site S)**, memverifikasi setiap checksum terhadap **`frontend/asset-manifest.sha256`**, dan menyimpan cadangan snapshot bersih ke Zona Recovery (`.multisite-recovery/<project>/asset-snapshots/`).
2. **Kebijakan Cache Edge Terukur (`infra/multisite/nginx/cdn-edge.conf.template` & `docker-compose.yml`):** Parameter runtime baku disetel ke **`FLASH_CACHE_SIZE=100m`** (`1m` saat uji eviction paksa), **`FLASH_CACHE_TTL=5m`**, `inactive=30m`, **`proxy_cache_lock on`** (menyatukan lonjakan dingin paralel ke 1 fetch origin saja), serta **`proxy_cache_use_stale`** saat origin tersendat:

```nginx
proxy_cache_path /var/cache/nginx/cdn levels=1:2 keys_zone=cdn_cache:10m
                 max_size=${{FLASH_CACHE_SIZE}} inactive=30m use_temp_path=off;

upstream object_store {{
    zone object_store 64k;
    server ${{LOCAL_MINIO_HOST}}:9000 resolve max_fails=2 fail_timeout=3s;
    server ${{PEER_MINIO_HOST}}:9000 resolve backup max_fails=2 fail_timeout=3s;
    keepalive 16;
}}

location ~ "^/assets/((product-images|branding|banners)/[A-Za-z0-9][A-Za-z0-9._-]+\\.(webp|svg)|bundle/[a-z-]+\\.[a-f0-9]{{16}}\\.(js|css))$" {{
    proxy_pass http://object_store$uri;
    proxy_cache cdn_cache;
    proxy_cache_valid 200 ${{FLASH_CACHE_TTL}};
    proxy_cache_lock on;
    proxy_cache_use_stale error timeout updating http_500 http_502 http_503 http_504;
    add_header X-Cache-Status $upstream_cache_status always;
    add_header X-Edge-Site "${{SITE_NAME}}" always;
}}
```

3. **Jaring Pengaman Lapisan Terakhir (`@asset_backend_fallback`):** Pada `site-ingress.conf.template` (`baris 57–73`), apabila baik `edge-j` maupun `edge-s` tidak dapat dijangkau bersamaan (`502/503/504`), blok `error_page 502 503 504 = @asset_backend_fallback` secara otomatis melayani statis dari `/frontend` Express dengan header penanda **`X-Asset-Fallback: express`**.
4. **Kontrol CDN di Backend (`backend/src/api/server.js`, baris 19–43):** Backend mengendalikan pemilihan CDN Edge secara langsung melalui daftar `[process.env.LOCAL_EDGE_HOST, process.env.PEER_EDGE_HOST]` dengan batas waktu `AbortSignal.timeout(2500)` ms. Setiap permintaan `/assets/*` dicoba ke `LOCAL_EDGE_HOST` terlebih dahulu, otomatis *failover* ke `PEER_EDGE_HOST` jika lokal gagal, meneruskan header cache (`X-Cache-Status`, `X-Edge-Site`, `Cache-Control`, `ETag`), menambahkan header jejak **`X-Asset-Via: backend-><host>`**, serta mengaktifkan fallback lokal Express (`X-Asset-Fallback: express`) bila seluruh edge tidak terjangkau.

## 3. Verifikasi Siklus Cache, Eviction LRU, Failover Origin, & Beban `1,000 VU`

![Gambar 5.2 Perbandingan Kinerja Profil 1,000 VU: CDN Static Assets (902 ms p95, 0% Error) vs Jalur API Baca & Tulis](../evidence/chart_3_c10_1000vu_profiles.png)

**Tabel 5.1 — Ringkasan Verifikasi Fungsional & Stres CDN MinIO + Nginx Edge**

| Pengujian CDN / MinIO | Skenario Terukur yang Dijalankan | Hasil Faktual Tercatat | Status |
|---|---|---|---|
| **Dual Upload & Audit SHA-256** | `asset-admin upload` & pemeriksaan objek di `minio-j` dan `minio-s` | **`{c13['minioAssetCount']['j']}/{c13['minioAssetCount']['manifest']}`** (`minio-j`) & **`{c13['minioAssetCount']['s']}/{c13['minioAssetCount']['manifest']}`** (`minio-s`) cocok `frontend/asset-manifest.sha256` | **PASS** |
| **Siklus Cache `MISS -> HIT -> EXPIRED`** | Penarikan melalui `/_site/site-j` & `/_site/site-s` lalu verifikasi hangat akhir | Transisi nyata header **`X-Cache-Status: MISS -> HIT -> EXPIRED`**; kedua situs melaporkan **`HIT`** pada status hangat | **PASS** |
| **LRU Cache Eviction Nyata** | Setel zona edge berkapasitas kecil `1m` dan banjiri aset beragam | Eviction otomatis Nginx LRU memangkas isi cache disk dari **`76` berkas menjadi `36` berkas** tanpa error HTTP | **PASS** |
| **Failover Edge & Origin Lintas Situs** | Matikan `edge-j`, lalu matikan `minio-j` di tengah permintaan gambar | `ingress-j` membelok ke **`edge-s`**, dan `edge-s` otomatis memakai **`minio-j`/`minio-s`** backup origin (`200 OK`) | **PASS** |
| **Pemulihan Aset Bencana Total** | Musnahkan kedua container + volume `minio-j` & `minio-s`, lalu jalankan `asset-admin restore` | Seluruh `28/28` aset pulih dari snapshot zona recovery dalam fase infra `53,3s / 64,5s` (RTO total `{sc_full1['serviceRtoExactSeconds']}s` / `{sc_full2['serviceRtoExactSeconds']}s`), **`200 OK`** | **PASS** |
| **Stres Isolasi CDN `1,000 VU`** | Penarikan terfokus aset statis melalui Nginx CDN Edge pada **`1,000 VU`** | **`{l_cdn['rps']:.2f} req/s`**, `{l_cdn['requests']:,}` reqs selesai, **`p95 = {l_cdn['p95Ms']:.2f} ms <= 1,000 ms`**, **`0.00%` error** | **PASS** |
| **Bebas Hambatan di Beban Campuran `1M`** | **`200,000`**, **`100,000`**, & **`99,226`** request aset di tengah beban toko bervolume 1 juta | Latensi aset `p95` terjaga di **`63,56 – 172,62 ms`**, **`0` error** | **PASS** |

## 4. Kesimpulan & Batasan Arsitektural CDN Lokal

Hasil uji membuktikan bahwa arsitektur CDN + Object Storage TEDUH berhasil melindungi jalur aplikasi backend & PostgreSQL: pada saat beban murni aset dinaikkan hingga **`1,000 VU`** (`{l_cdn['rps']:.2f} req/s`, `p95 = {l_cdn['p95Ms']:.2f} ms`, `0,00%` error) maupun di tengah **1 juta pengunjung kumulatif**, edge cache menyajikan konten gambar WebP dalam hitungan sub-detik tanpa membebani CPU maupun I/O tulis database.

> [!NOTE]
> **Batasan Jujur Pertemuan 5:** Dalam topologi simulasi Docker lokal ini terdapat `1` kontainer Edge (`edge-j`, `edge-s`) serta `1` MinIO (`minio-j`, `minio-s`) di atas host SSD yang sama, tanpa jarak geografis ISP maupun DNS Anycast sejati seperti Cloudflare/CloudFront di produksi nyata. Namun pola arsitektural (*cache headers, proxy lock, dual origins, immutable SHA-256 URLs, & decoupling dari Express/PostgreSQL*) mencerminkan standar desain CDN industri sepenuhnya.
"""
    reports.append(('06_P5_Content_Delivery_Network', {
        'meeting_label': 'Pertemuan 5 — Content Delivery Network (CDN)',
        'title': 'Content Delivery Network (CDN), Dual-Origin MinIO SHA-256, dan Penyampaian Aset Statis',
        'subtitle': 'Pemisahan Metadata API vs Biner Aset, Nginx LRU Cache (MISS/HIT/EXPIRED), Failover Cross-Site, & Uji Stres 1,000 VU (1,349 req/s)',
        'short_header': 'Pertemuan 5: Content Delivery Network',
        'honest_status': 'Lulus Penuh (28/28 Aset SHA-256, Dual Edge HIT, Stres CDN 1,000 VU p95 902.05 ms, 0.00% Error)',
    }, r6_md))

    # Build combined all-in-one report (00_Laporan_Lengkap_TEDUH_MultiSite) with 1 single architecture diagram
    combined_sections = []
    for idx, (_stem, meta, body) in enumerate(reports, start=1):
        shifted = regex.sub(r'^(#{1,4}) ', lambda m: '#' + m.group(1) + ' ', body.strip(), flags=regex.MULTILINE)
        shifted = regex.sub(r'!\[[^\]]*\]\(\.\./evidence/diagram_[^)]+\)\s*\r?\n?', '', shifted)
        combined_sections.append(
            f"# Bagian {idx} — {meta['meeting_label']}\n\n"
            f"**{meta['title']}**  \n"
            f"*{meta['subtitle']}*\n\n"
            f"{shifted}"
        )
    combined_header = (
        "# Diagram Arsitektur Utama (Gabungan P1–P5)\n\n"
        "![Gambar 1 Arsitektur Master Lengkap Multi-Site TEDUH (Sumber Editable: TEDUH_Arsitektur_Final.drawio)](../evidence/diagram_01_Arsitektur_Master_Lengkap.png)\n\n"
        "*Satu diagram arsitektur utama untuk keseluruhan laporan gabungan (berkas editable terbaru: `reports/TEDUH_Arsitektur_Final.drawio`).*\n\n---\n\n"
    )
    combined_md = combined_header + "\n\n---\n\n".join(combined_sections) + "\n"
    combined_reports = [
        ('00_Laporan_Lengkap_TEDUH_MultiSite', {
            'meeting_label': 'Laporan Lengkap Gabungan (Pertemuan 1–5)',
            'title': 'Laporan Lengkap Sistem Flash-Sale E-Commerce Multi-Site Elastis (TEDUH)',
            'subtitle': 'Kompilasi Terpadu Arsitektur Sistem, DRP, Kontainerisasi, Stress Test & Autoscaling, Uji DR & Restore (2-Host), serta CDN MinIO',
            'short_header': 'Laporan Lengkap TEDUH Multi-Site (P1–P5)',
            'honest_status': 'Kompilasi Resmi 6 Laporan Utama (P1 Arch, P1 DRP, P2, P3, P4 + Backup 30s & 2-Host, P5 CDN)',
        }, combined_md),
        *reports,
    ]

    # Build MD and DOCX files
    for stem, meta, md_body in combined_reports:
        md_path = OUT_MD / f'{stem}.md'
        docx_path = OUT_DOCX / f'{stem}.docx'
        md_path.write_text(md_body, encoding='utf-8')
        md_to_academic_docx(md_body, docx_path, SRC_EVIDENCE, meta)

    # Copy verified supporting documents into supporting-documents/ with portable link sanitization
    import re
    support_files = [
        REDESIGN / 'FINAL_REVERIFICATION_LEDGER.md',
        REDESIGN / 'FINAL_CORRECTION_LEDGER.md',
        REDESIGN / 'FINAL_DEMO_RUNBOOK.md',
        REDESIGN / 'FINAL_ORAL_DEFENSE_GUIDE.md',
        REDESIGN / 'FINAL_EVIDENCE_INDEX.md',
        REDESIGN / 'FINAL_REPORT_CONSISTENCY_MATRIX.md',
        REDESIGN / 'FINALIZATION_LEDGER.md',
        REDESIGN / 'R0_R6_AUDIT_LEDGER.md',
        REDESIGN / '01_ARCHITECTURE_SPECIFICATION.md',
        REDESIGN / '02_DATABASE_SHARDING_DESIGN.md',
        REDESIGN / '03_MULTI_SITE_TOPOLOGY.md',
        REDESIGN / '04_HIGH_AVAILABILITY_DESIGN.md',
        REDESIGN / '05_DISASTER_RECOVERY_PLAN.md',
        REDESIGN / '06_SCALING_STRATEGY.md',
        REDESIGN / '07_ACCEPTANCE_CRITERIA.md',
        REDESIGN / '08_IMPLEMENTATION_CHECKPOINTS.md',
        REDESIGN / '09_LECTURER_REQUIREMENTS_TRACEABILITY.md',
        REDESIGN / '10_ONE_MILLION_CAPACITY_MODEL.md',
        REDESIGN / 'checkpoint-evidence' / 'FINAL_CHECKPOINT_MATRIX.md',
    ]

    support_names = {sf.name for sf in support_files}

    def sanitize_supporting_links(text: str, src_file: Path) -> str:
        def repl(match):
            label, href = match.group(1), match.group(2)
            if href.startswith(('http://', 'https://', 'mailto:', '#')):
                return match.group(0)
            clean_href = href.split('#')[0]
            if clean_href == 'diagrams/TEDUH_MULTI_SITE.drawio':
                return f'[{label}](../diagrams/TEDUH_MULTI_SITE.drawio)'
            if clean_href.startswith('reports/evidence/'):
                return f'[{label}](../evidence/{Path(clean_href).name})'
            if clean_href.startswith('final-submission/reports/'):
                return f'[{label}](../reports/)'
            if clean_href.startswith('final-submission/report-sources/'):
                return f'[{label}](../report-sources/{Path(clean_href).name})'
            cand_name = Path(clean_href.rstrip('/')).name
            if cand_name and (SUB_EVIDENCE / cand_name).exists():
                return f'[{label}](../evidence/{cand_name})'
            if cand_name in support_names:
                return f'[{label}]({cand_name})'
            if clean_href == 'final-submission/':
                return f'[{label}](../README.md)'
            # Not bundled in portable final-submission -> express transparently as inline repo-relative path
            try:
                resolved_repo = (src_file.parent / clean_href).resolve().relative_to(ROOT).as_posix()
            except Exception:
                resolved_repo = clean_href
            return f'`{label}` (`repo: {resolved_repo}`)'
        return re.sub(r'\[([^\]]+)\]\(([^)]+)\)', repl, text)

    for sf in support_files:
        if sf.exists():
            raw_txt = sf.read_text(encoding='utf-8')
            (SUB_SUPPORT / sf.name).write_text(sanitize_supporting_links(raw_txt, sf), encoding='utf-8')

    readme_sub = f"""# TEDUH Elastic Multi-Site Flash Sale E-Commerce — Final Academic Submission Package

**Kelompok 1 · Program Studi Sistem Informasi · UIN Sunan Ampel Site S · Semester 5**  
**Mata Kuliah:** Cloud Computing · **Dosen Pengampu:** Pak Yasin (`[Nama Lengkap & Gelar Dosen]`)  
**Tim Penyusun:** Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho *(isi NIM masing-masing pada halaman sampul sebelum penyerahan)*  
**Arsitektur Kanonik:** Revision 2 — Elastic Multi-Site Sharding (`Cand 4a`, Default `N=3` Shards, `31` Kontainer)  
**Struktur Akademik:** **5 Pertemuan / 6 Laporan Utama** (`01_P1_Spesifikasi_Arsitektur_Sistem`, `02_P1_Disaster_Recovery_Plan`, `03_P2_Containerization`, `04_P3_Stress_Testing_dan_Autoscaling`, `05_P4_Disaster_Recovery_Test_dan_Restore`, `06_P5_Content_Delivery_Network`) — **bebas laporan P6**.  

---

## Struktur Direktori Paket Final (`final-submission/`)

| Subdirektori / Berkas | Isi Utama | Keterangan |
|---|---|---|
| `reports/` | `01_P1_Spesifikasi_Arsitektur_Sistem.docx` s/d `06_P5_Content_Delivery_Network.docx` | Tepat **6 laporan akademik resmi (.docx)** memakai **5 diagram ringkas `P1–P5`**, sampul formal, header berulang tabel, dan nomor halaman dinamis. |
| `report-sources/` | `01_P1_Spesifikasi_Arsitektur_Sistem.md` s/d `06_P5_Content_Delivery_Network.md` | Tepat **6 sumber Markdown (.md)** bersesuaian 1:1 dengan seluruh tautan relatif `../evidence/*.png` terverifikasi aktif. |
| `diagrams/` | `TEDUH_MULTI_SITE.drawio` + PNG hasil render | Berkas master diagram Draw.io editable & hasil ekspor PNG resolusi tinggi. |
| `evidence/` | `12` diagram, `11` grafik (`chart_1..chart_11`), `5` UI PNG, `3` live DR PNG, & ringkasan JSON (`q1-summary.json`, `f1`, `f2`, `r1–r4`, `c11`, `c13`) | Artefak empiris bebas rahasia/kredensial. |
| `supporting-documents/` | `FINAL_DEMO_RUNBOOK.md`, `FINAL_ORAL_DEFENSE_GUIDE.md`, `FINAL_EVIDENCE_INDEX.md`, `FINAL_REPORT_CONSISTENCY_MATRIX.md`, `FINAL_CORRECTION_LEDGER.md`, `FINAL_CHECKPOINT_MATRIX.md`, spesifikasi `01`–`10` | Dokumentasi teknis pendukung & ketertelusuran audit. |
| `MANIFEST.sha256` | Daftar checksum SHA-256 seluruh berkas dalam paket | Validasi integritas portabel. |
"""
    (FINAL_SUB / 'README.md').write_text(readme_sub, encoding='utf-8')
    print('GENERATED_6_REPORTS_AND_SUPPORTING_DOCS')


if __name__ == '__main__':
    main()

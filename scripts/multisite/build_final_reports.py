"""Generate the exact six Indonesian academic reports covering 5 meetings (P1 Arch, P1 DRP, P2, P3, P4, P5) in Markdown and DOCX, plus portable final-submission packaging."""

import json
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
    # Clean rebuild of active final-submission subdirs so zero legacy P6 files can persist
    for d in (OUT_MD, OUT_DOCX, SUB_EVIDENCE, SUB_DIAGRAMS, SUB_SUPPORT):
        if d.exists():
            shutil.rmtree(d)
        d.mkdir(parents=True, exist_ok=True)

    # Copy canonical visual assets & JSON summaries so submission ZIP is 100% self-contained
    for png in sorted(SRC_EVIDENCE.glob('*.png')):
        shutil.copy2(png, SUB_EVIDENCE / png.name)
    for png in sorted(SRC_EVIDENCE.glob('diagram_*.png')):
        shutil.copy2(png, SUB_DIAGRAMS / png.name)
    drawio_src = REDESIGN / 'diagrams' / 'TEDUH_MULTI_SITE.drawio'
    shutil.copy2(drawio_src, SUB_DIAGRAMS / 'TEDUH_MULTI_SITE.drawio')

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

**Proyek:** TEDUH Elastic Multi-Site Flash Sale E-Commerce (`teduh-multisite`, Revision 2 — `Cand 4a`)  
**Identitas Akademik:** Cloud Computing · Kelompok 1 (Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho) · Prodi Sistem Informasi · UIN Sunan Ampel Surabaya · Semester 5  
**NIM Anggota:** `[NIM Masing-Masing Anggota — Lengkapi Sebelum Penyerahan]`  
**Dosen Pengampu:** Pak Yasin (`[Nama Lengkap & Gelar Dosen]`)  
**Tanggal Kompilasi Teknis:** `26 November 2026` · **Tanggal Pengumpulan Resmi:** `[Tanggal Pengumpulan Resmi]`  

---

## 1. Tujuan, Konteks Bisnis, dan Penolakan Global Single-Primary

Dokumen pertama Pertemuan 1 ini menetapkan **spesifikasi arsitektur lengkap sistem** (`P1–P5`) untuk platform e-commerce flash sale **TEDUH** (`Revision 2 — Elastic Multi-Site Sharding`, konfigurasi **`Cand 4a`**). Sesuai kritik kuliah oleh **Pak Yasin**, perancangan infrastruktur awan tidak boleh dimulai dari sekadar memilih daftar perangkat atau memperbanyak replika secara buta, melainkan berangkat dari **kebutuhan proses bisnis transaksional** serta identifikasi titik sumbatan tulis (*write bottleneck*) maupun *single point of failure*.

Secara spesifik, arsitektur ini menolak rancangan lama *global single-primary database* karena seluruh transaksi penulisan keranjang multi-item akan mengantre pada satu node induk tunggal meski backend Express maupun read replica diperbanyak. Sebagai solusi terdistribusi, penulisan dipecah menjadi **shard database independen (`A, B, C` secara default, minimum `2`, dapat bertambah elastis menjadi `4` ke atas)** yang disebar bersilang di dua domain kegagalan logis (**Jakarta** dan **Surabaya**) ditambah **Recovery & Control Zone** di luar jalur request HTTP.

## 2. Alur Bisnis End-to-End & Ruang Lingkup Fungsional Terverifikasi

Setiap pengunjung dan pembeli melewati delapan tahapan proses bisnis dari penjelajahan katalog hingga penerimaan faktur ber-ID unik global:

![Gambar 1.1 Alur Proses Bisnis End-to-End Pelanggan Flash Sale TEDUH](../evidence/diagram_02_Proses_Bisnis_Pengguna.png)

**Tabel 1.1 — Batasan Ruang Lingkup Fungsional Pertemuan 1 & Alasan Desain**

| Domain Bisnis | Perilaku Implementasi Terverifikasi | Alasan Pembatasan Ruang Lingkup P1 |
|---|---|---|
| **Identitas & Sesi** | Login demo via `POST /api/session/demo-login` (`Alya`, `Bima`, `Citra`, + akun uji) disimpan terpusat pada cluster Redis Sentinel **`teduh-sessions`** | Memfokuskan demonstrasi pada ketahanan sesi terdistribusi lintas kontainer backend & lintas situs tanpa kompleksitas OAuth/OIDC produksi. |
| **Alamat Pengiriman** | Ditampilkan sebagai **read-only snapshot** (`default_address` dari shard pemilik pembeli, dibekukan permanen ke kolom `orders.delivery_address`) | Menjawab lingkup awal P1 agar modul profil CRUD terpisah tidak mengaburkan fokus komputasi awan sekaligus menjamin historis faktur tidak berubah bila profil diubah. |
| **Pembayaran Simulasi** | Pilihan `QRIS`, `BANK_TRANSFER`, dan `E_WALLET` (`SIMULATED_PAID`), dengan **harga & subtotal dihitung otoritatif oleh PostgreSQL** | Menghindari ketergantungan gateway eksternal sambil menjaga validasi harga sisi server (*tamper-proof*). |
| **Pasokan Inventori Kanonik** | **`8` SKU berjumlah tepat `940` unit** dipartisi hak disjoin ke shard aktif (`A: 315`, `B: 314`, `C: 311` saat `N=3`) | Menjamin hukum kekekalan pasokan global (`Supply = Spendable + Sold + InFlight`) dengan `0` *oversell* di balapan konkuren. |
| **Semantik Respons Jujur** | Wajib header `Idempotency-Key` UUIDv4 mentah; membedakan **`201 CREATED`**, **`200 DUPLICATE`**, **`409 LOCAL_STOCK_UNAVAILABLE`**, **`409 SOLD_OUT`**, dan **`409 IDEMPOTENCY_CONFLICT`** | Memberi umpan balik akurat kepada pengguna saat shard lokal kehabisan hak stok dibanding habis global maupun konflik pemakaian kunci. |

## 3. Arsitektur Master Kanonik & Lapisan Komponen (`31` Kontainer, `5.50 GiB`)

Diagram arsitektur master lengkap berikut menjadi kontrak desain tunggal yang berlaku seragam di seluruh pertemuan **P1 sampai P5**:

![Gambar 1.2 Arsitektur Kanonik Master Lengkap TEDUH Revision 2 (Default N=3, 31 Kontainer)](../evidence/diagram_01_Arsitektur_Master_Lengkap.png)

**Tabel 1.2 — Dekomposisi 5 Lapisan Sistem Lintas Pertemuan P1–P5 (Default `N=3`)**

| Lapisan | Layanan Terkait (`docker-compose.yml`) | Peran Kunci & Pemisahan Jalur | Implementasi Lanjutan pada Pertemuan |
|---|---|---|---|
| **1. Routing & Ingress** | `global-router` (`96 MiB`), `ingress-j`, `ingress-s` (`96 MiB` × 2) | Failover kesehatan antarsitus, pemisah `/api/` vs `/assets/`, fallback darurat `@asset_backend_fallback` | P2 (`Containerization`) & P5 (`CDN Edge`) |
| **2. Stateless App & Cache** | `backend-{{j,s}}` (`4×192m`, scale `1–6`), `redis-session-{{j,s}}` + `3` Sentinel (`teduh-sessions`), `redis-cache-{{j,s}}` | Ekspres *stateless*; pool **`Cand 4a`** (`writer=6, key=4, catalog=4` per shard); lookup `O(1)` tanpa DB pusat; cache katalog `500 ms` + coalescing | P2 (`Routing/Sharding`) & P3 (`Stateless Scaling`) |
| **3. Data Partitioned (Pgpool + PG 16)** | `pool-{{a,b,c}}-{{j,s}}` (`6×128m`), `pg-{{a,b,c}}-{{j,s}}` (`6×448m`), `4.096` buket virtual | Write sharding disjoin (`(buyer_id*37)%4096`), idempotensi berpartisi (`sha256(key)%4096`), `Pgpool R/W split` (`children=64`), **`FIRST 1 SyncRep`** | P2 (`DB Sharding`), P3 (`Elastisitas 3<->4 / 2<->3`), P4 (`HA & Recovery`) |
| **4. Dual-Origin CDN & Storage** | `minio-j`, `minio-s` (`2×256m`), `edge-j`, `edge-s` (`2×64m`), `asset-admin` | **`28` objek WebP/JS/CSS** tervalidasi SHA-256 (`asset-manifest.sha256`), cache edge `100m LRU` (`MISS -> HIT -> EXPIRED`) | P5 (`Content Delivery Network`) |
| **5. Recovery & Control Plane** | `recovery-backup` (`128m`), `redis-sentinel-r` (`32m`), `db-scaler.cjs`, `backend-scaler.cjs`, `ha-coordinator.cjs`, `live-migration.cjs`, `backup-manager.cjs` | Terisolasi **sepenuhnya di luar jalur HTTP**; scheduler dump `30s`, `/recovery-wal`, `topology.lock`, fencing `.fenced` (`exit 78`) | **P1 DRP (Dokumen 2)**, P3 (`db-scaler`), P4 (`DR Test & Restore`) |

## 4. Keputusan Desain Arsitektural (`ADR-01` s/d `ADR-14`)

**Tabel 1.3 — Ringkasan Keputusan Arsitektural & Trade-Off Teknis**

| ID | Keputusan Arsitektural Utama | Alternatif yang Ditolak & Alasan Penolakan |
|---|---|---|
| **ADR-01 & 02** | Dual Active Logical Sites + Zero-Registry Affinity `(buyer_id * 37) % 4096` + default `3` shard elastis (`min 2`) | *Global Single Primary* ditolak karena menjadi hambatan tulis terpusat; lookup shard ke tabel pusat ditolak karena menambah latency hot-path. |
| **ADR-03 & 04** | Escrow hak stok disjoin per shard + partisi global `Idempotency-Key` (`SHA-256 % 4096`) | Distributed **2-Phase Commit (2PC)** tiap checkout ditolak karena kompleksitas lock terdistribusi saat balapan flash sale. |
| **ADR-05 & 06** | Per-shard Pgpool-II `streaming_replication` + `synchronous_commit=on` (`FIRST 1`) | Replikasi asinkron penuh ditolak pada mode `PROTECTED` karena hilangnya transaksi terkonfirmasi saat Primary situs mati (`RPO > 0`). |
| **ADR-07 & 08** | Redis Sentinel **`teduh-sessions`** (`resolve-hostnames no`) + Dual MinIO & Nginx CDN Edge | Sticky session L4 saja ditolak karena sesi gugur saat container backend dimatikan; mengirim gambar melalui Node.js merusak latensi API. |
| **ADR-09 & 10** | Control Plane eksternal (`db-scaler` daemon, `topology.lock`, `.fenced` exit `78`) terpisah dari jalur data Nginx | Penempatan autoscaler di thread LB ditolak karena memblokir request saat `pg_basebackup`; optimisme promosi tanpa fencing memicu *split-brain*. |
| **ADR-11 s/d 14** | Sekuens ID `10^12` per shard, Pgpool `num_init_children = 64` + dynamic children, serta jalur `same-shard 1-TX` & `keyPools (max=4)` | Auto-increment `1,2,3...` global bentrok antarsitus; pool bersama pada R2 menyebabkan antrean lintas-shard sebelum `Cand 4a`. |

## 5. Batasan Jujur Lingkungan Lokal & Pemisahan Dokumen DRP

> [!IMPORTANT]
> **Pengungkapan Lingkup Jujur P1:**
> 1. **Domain Kegagalan Logis di 1 Host Fisik:** Jakarta, Surabaya, dan Recovery Zone berbagi **1 CPU host Windows 11 (`Intel i5-12450HX`, `12` vCPU WSL2), `15.48 GiB` Docker RAM, dan `1` SSD NVMe fisik (`sdd`)**. Ketahanan yang dibuktikan ialah isolasi jaringan, proses kontainer, volume per layanan, dan protokol replikasi — bukan redundansi geografis gedung fisik.
> 2. **Titik Tunggal Lapisan Kontrol Lokal:** Profil Docker lokal menjalankan `1` kontainer `global-router` (`96 MiB`) dan `1` `recovery-backup` (`128 MiB`); deployment produksi nyata memerlukan penyeimbang Multi-AZ dan object storage regional terpisah.
> 3. **Pemisahan Laporan Pertemuan 1:** Spesifikasi terperinci mengenai risiko bencana, skenario kegagalan (`DR-S01..DR-S09`, `DR-C01..DR-C05`), target matematis **RTO/RPO**, arsitektur WAL kontinu, dan strategi *hard fencing* dimuat pada laporan Pertemuan 1 terpisah (**`02_P1_Disaster_Recovery_Plan.docx`**) untuk dieksekusi empiris pada **Pertemuan 4**.
"""
    reports.append(('01_P1_Spesifikasi_Arsitektur_Sistem', {
        'meeting_label': 'Pertemuan 1 (Dokumen 1/2) — Spesifikasi Arsitektur Sistem',
        'title': 'Spesifikasi Arsitektur Multi-Site Elastis TEDUH Flash Sale E-Commerce',
        'subtitle': 'Desain P1-P5 Terintegrasi: Dual-Active Sharding, Separation of Concerns, Escrow Hak Stok & Dual MinIO CDN',
        'short_header': 'Pertemuan 1: Spesifikasi Arsitektur',
        'honest_status': 'C1 PASS | Arsitektur Kanonik Revision 2 (Cand 4a) Terverifikasi Lintas P1-P5 (DRP Rinci Disajikan Terpisah)',
    }, r1_md))

    # ==================================================================
    # LAPORAN 2 — PERTEMUAN 1 (2/2): DISASTER RECOVERY PLAN (DRP)
    # ==================================================================
    r2_md = f"""# Laporan Pertemuan 1 — Disaster Recovery Plan (DRP)

**Proyek:** TEDUH Elastic Multi-Site Flash Sale E-Commerce (`teduh-multisite`, Revision 2)  
**Identitas Akademik:** Cloud Computing · Kelompok 1 (Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho) · Prodi Sistem Informasi · UIN Sunan Ampel Surabaya · Semester 5  
**NIM Anggota:** `[NIM Masing-Masing Anggota — Lengkapi Sebelum Penyerahan]`  
**Dosen Pengampu:** Pak Yasin (`[Nama Lengkap & Gelar Dosen]`)  
**Tanggal Kompilasi Teknis:** `26 November 2026` · **Tanggal Pengumpulan Resmi:** `[Tanggal Pengumpulan Resmi]`  

---

## 1. Tujuan & Posisi Dokumen DRP dalam Pertemuan 1

Laporan ini adalah dokumen **kedua yang berdiri sendiri pada Pertemuan 1** sebagai cetak biru ketahanan bencana (**Disaster Recovery Plan / DRP**) sebelum uji destruktif dijalankan di **Pertemuan 4**. Fokus DRP TEDUH ditetapkan secara ketat oleh batasan arsitektur Pertemuan 1: **melindungi integritas transaksi terkonfirmasi (`RPO = 0s` pada kegagalan satu situs), mencegah pencabangan histori database (split-brain) saat situs pulih kembali, dan menyediakan rute pemulihan total ketika ke-2 situs aktif kehilangan volume secara bersamaan**.

Seluruh kebijakan DRP merujuk pada struktur master kanonik P1 berikut (`global-router` + Domain Jakarta + Domain Surabaya + Zona Recovery/Backup independen):

![Gambar 1.1 Arsitektur Kanonik Master Lengkap TEDUH Revision 2 Sebagai Landasan DRP](../evidence/diagram_01_Arsitektur_Master_Lengkap.png)

## 2. Arsitektur Zona Recovery, Cadangan Terjadwal, dan Arsip WAL Kontinu

Agar skenario terburuk (hancurnya kedua situs aktif Jakarta dan Surabaya serentak) tidak memusnahkan seluruh salinan cadangan, Zona Recovery memisahkan tiga jalur artefak persisten pada `.multisite-recovery/<project>/`:
1. **Cut Fisik + Logis Konsisten Lintas Shard (`/recovery/cuts/`):** `backup-manager.cjs` mengeksekusi **`pg_basebackup`** fisik ditambah **`pg_dump -Fc`** per shard aktif beserta validasi digest SHA-256 dan snapshot kepemilikan `topologyManifestSnapshot`.
2. **Backup Terjadwal Otomatis (`30 detik`, Retensi `4`):** Kontainer `recovery-backup` menjalankan `recovery-backup-loop.sh` setiap `FLASH_BACKUP_INTERVAL=30s` terhadap seluruh shard aktif pada `topology-manifest.json`, disertai pemeriksaan TOC **`pg_restore --list`** & pruning otomatis.
3. **Arsip WAL Kontinu (`/recovery-wal`):** Setiap Primary & Standby PostgreSQL mengirim segmen WAL kontinu ke penyimpanan recovery terpisah (`archive_mode=on`), menjadi jembatan krusial antara titik *cut* terakhir hingga detik terjadinya bencana untuk menjaga `RPO = 0 detik`.

![Gambar 1.2 Cetak Biru Arsitektur DRP Pertemuan 1: Zona Recovery, Scheduled Dump & Arsip WAL](../evidence/diagram_09_Arsitektur_DRP_Backup_WAL.png)

> [!WARNING]
> **Prinsip Validasi DRP Pertemuan 1:** Memverifikasi checksum **SHA-256** berkas arsip dan mengeksekusi **`pg_restore --list`** hanya membuktikan *keutuhan berkas di disk* (*at-rest integrity*). Kedua langkah tersebut **tidak pernah cukup** membuktikan sistem dapat bangkit kembali tanpa uji rekonstruksi penuh ke volume kosong yang diikuti transaksi tulis lanjutan (*diuji penuh pada Pertemuan 4*).

## 3. Kebijakan Ketahanan State Machine, Hard Fencing (`exit 78`), & `pg_rewind`

Sebagaimana pertanyaan kritis di perkuliahan mengenai risiko **situs padam lalu menyala ulang (split-brain)**, desain DRP Pertemuan 1 menetapkan transisi state machine **`PROTECTED -> FENCING -> DEGRADED -> REPROTECTING -> PROTECTED`** dengan pagar tiga lapis:

![Gambar 1.3 State Machine Ketahanan Situs, Pagar Keras .fenced (exit 78), dan Failback pg_rewind](../evidence/diagram_10_Kegagalan_Situs_Fencing_Failback.png)

- **`PROTECTED` (`SyncRep FIRST 1`):** Transaksi `201 CREATED` hanya diakui sesudah `synchronous_commit=on` ter-flush di Primary maupun Sync Standby lintas situs (`RPO = 0s`).
- **`FENCING / UNKNOWN` (`topology.lock` + `.fenced`):** Saat koordinator mendeteksi kegagalan total situs, penanda persisten **`.fenced`** ditulis ke situs bermasalah dan Pgpool melepas node mati *sebelum* Standby sehat dipromosikan. Kontainer Primary lama yang mencoba hidup lagi tanpa sinkronisasi otomatis ditolak oleh entrypoint dengan **`exit code 78`**.
- **`DEGRADED` Terkendali:** Situs yang masih hidup melanjutkan layanan dengan `synchronous_commit` diturunkan ke durabilitas lokal sembari terus mengarsipkan WAL ke zona recovery dan membuka penanda peringatan *degraded* secara transparan pada `/api/health`.
- **`REPROTECTING -> PROTECTED` (`pg_rewind`):** Situs yang pulih wajib menjalani **`pg_rewind`** terhadap timeline Primary baru sebelum berkas `.fenced` dihapus, di-*attach* ulang via PCP (`pcp_attach_node`), dan dikembalikan ke mode sinkron penuh.

## 4. Matriks Risiko, Target SLA/RPO/RTO & Skenario Uji Baku (`DR-S01` s/d `DR-C05`)

**Tabel 1.1 — Matriks Risiko Strategis DRP & Rancangan Kontrol Target**

| ID Risiko | Ancaman / Gangguan | Dampak Operasional | Rancangan Target **RTO** | Rancangan Target **RPO** | Mekanisme Mitigasi P1 |
|---|---|---|---|---|---|
| **R-01** | Henti mendadak sebagian/seluruh `backend-{{j,s}}` | Antrean API sementara; sesi user rentan putus | `<= 60 detik` | **`0 detik`** (sesi di Redis) | Nginx `max_fails=1`, sesi eksternal `teduh-sessions`, reroute `global-router`. |
| **R-02** | Kematian Primary Redis Sesi (`redis-session-j`) | Pelanggan ter-logout massal saat flash sale | `<= 30 detik` | Sesi tersinkron | Kuorum **`2/3` Sentinel (`j, s, r`)** + `resolve-hostnames no` pada `redis@4.7.1`. |
| **R-03** | Padam total **seluruh kontainer & jaringan 1 situs** (`J` atau `S`) | Separuh Primary DB, CDN Edge, & Backend padam | `<= 300 detik` | **`0 detik`** (`PROTECTED`) | Koordinator HA + `.fenced` + promosi Sync Standby + reroute `global-router`. |
| **R-04** | Primary lama hidup lagi / partisi jaringan (*split-brain*) | Histori `orders` & hak stok terbelah dua | Instan (tolak boot) | **`0` divergensi** | Pagar **`.fenced` (`exit 78`)** & wajib `pg_rewind` sebelum rejoin. |
| **R-05** | **Hilangnya kedua salinan database & MinIO serentak** | Kebuntuan sistem tanpa satu pun replika lokal | `<= 300 detik` | `<= 60s` (**`0s` dengan WAL**) | Restore `pg_basebackup`/`pg_dump` dari zona recovery + replay **`/recovery-wal`** + `asset-admin restore`. |
| **R-06** | Gangguan CDN Edge atau Object Storage lokal (`edge`/`minio`) | Gambar storefront gagal dimuat (`404`/`502`) | `<= 30 detik` | **`0` aset rusak** | Failover ingress ke peer edge, peer MinIO `backup_origin`, plus fallback `@asset_backend_fallback`. |

**Tabel 1.2 — Spesifikasi Skenario Verifikasi Baku (Diteruskan ke Eksekusi Pertemuan 4)**

| Kode Skenario P1 | Skenario Pengujian Wajib untuk Pertemuan 4 | Kriteria Kelulusan Desain (`05_DISASTER_RECOVERY_PLAN.md`) |
|---|---|---|
| **`DR-S01` & `DR-R4-ALL-BE-DOWN`** | Matikan 1 / seluruh backend satu situs selama beban jalan | Pemindahan ke situs sehat tanpa kehilangan sesi atau duplikasi order (`200 DUPLICATE`). |
| **`DR-S02`, `S04`, `S05`** | Mati primary berurutan & padam total situs Jakarta maupun Surabaya simetris | Promosi sukses `RTO <= 300s`, `0` pesanan ACK hilang (`RPO = 0s`). |
| **`DR-S03`, `S06`, `R4-NET-ISOLATE`** | Partisi jaringan lintas-situs + percobaan menyalakan primary lama | Primary terisolasi ditolak menulis & ditolak booting (**`exit code 78`**). |
| **`DR-S07` (Kontrol Negatif Wajib)** | Hancurkan 2 salinan shard & pulihkan dari cut **TANPA WAL replay** | **WAJIB menunjukkan `RPO > 60s (FAIL)`** guna membuktikan snapshot periodik saja tidak memadai. |
| **`DR-S08` & `DR-ELASTIC`** | Beban `80 VU` di mode `DEGRADED` + outage pada konfigurasi elastis (`N=4`, `N=2`, tengah migrasi) | Situs selamat tetap melayani beban; migrasi melanjutkan aman lewat journal & `.fenced`. |
| **`DR-S09` & `R4-FULL-1/2`** | Pemusnahan **seluruh database, MinIO, Redis, & Ingress ke-2 situs serentak** + replay `/recovery-wal` | Rekonstruksi penuh bersih `<= 300s` RTO, `0` pesanan hilang, idempotensi utuh (`200 DUPLICATE`), aset `28/28`. |
| **`DR-C01..DR-C05`** | Mati Pgpool tunggal, matikan ke-2 cache katalog (`BYPASS`), mati Edge+MinIO, restart `global-router`, & retry commit-doubt | Fallback `BYPASS` & cross-site edge sukses, pemulihan router cepat, nol pengisian ulang saldo/pesanan. |

## 5. Penetapan Proposed SLA `99,9%` Bulanan vs Target Insiden (`RTO/RPO`) & Formula Teoretis

> [!IMPORTANT]
> **Pemisahan Tiga Tingkat Metrik Keandalan (Koreksi Kejelasan P1 DRP):**
> 1. **Proposed Monthly Availability SLA (`99,9%` per `30` Hari = Anggaran Downtime Maksimal `43,2 Menit` / `2.592 Detik`):** Target operasional yang diusulkan untuk kontinuitas layanan storefront & checkout dual-site per bulan kalender (`30 × 24 × 60 = 43.200 menit × 0,1% = 43,2 menit` total gangguan terencana maupun tak terencana).
> 2. **Target Pemulihan Per Insiden (`RTO <= 300s`, `RPO <= 60s`):** Dalam uji V2 pada `teduh-ms-r4`, pemulihan situs tunggal tercatat `< 90 detik` sedangkan rekonstruksi total *cold dual-site wipe* (`FULL-1/2`) memakan **`175,13 s` – `183,76 s`** (`~2,9–3,1 menit`), menyisakan margin besar di dalam anggaran **`43,2 menit/bulan`**, serta **`0` pesanan terkonfirmasi hilang (`observedAcknowledgedOrderLoss = 0`)** dengan pelaporan jujur batas atas paparan waktu `temporalRpoBoundSeconds = t0 - lastAck` (**bukan** klaim statis `rpoSeconds: 0`).
> 3. **Formula Ketersediaan Komposit Teoretis `99,9975%` (`A_dual = 1 - (1 - A_site)^2`):** Jika masing-masing pusat data fisik terpisah mencapai `A_site = 0,995` (`99,5%`), maka lapisan paralel teoretis memberi batas atas matematis `1 - (0,005)^2 = 0,999975` (`99,9975%`). Angka ini adalah **model teoretis multi-region masa depan, BUKAN klaim hasil pengukuran laptop lokal**; pada host uji lokal ketersediaan total tetap dibatasi `1` `global-router`, `1` volume `recovery-backup`, serta `1` SSD NVMe (`sdd`) dan OS host Windows 11.
> 4. **Gerbang Uji Wajib P1 -> P4 (`DR-S07` & Pre-Replay Audit):** Uji kontrol negatif `DR-S07` (`walReplay: false`) wajib gagal menembus batas RPO (`> 60 s`) untuk membuktikan snapshot berkala tanpa WAL tidak memadai, dan seluruh verifikasi pemulihan pasca-V1 wajib memvalidasi payload penuh (`userId`, alamat hash, metode pembayaran, total, item) *sebelum* replay `200 DUPLICATE`.
"""
    reports.append(('02_P1_Disaster_Recovery_Plan', {
        'meeting_label': 'Pertemuan 1 (Dokumen 2/2) — Disaster Recovery Plan (DRP)',
        'title': 'Disaster Recovery Plan (DRP) Multi-Site, Hard Fencing, dan Target SLA/RTO/RPO',
        'subtitle': 'Cetak Biru P1 Dieksekusi di P4: Proposed 99.9% Monthly SLA (43.2m), Arsip WAL, Hard Fencing exit 78, & Matriks DR-S01..DR-C05',
        'short_header': 'Pertemuan 1: Disaster Recovery Plan',
        'honest_status': 'C1 Blueprint DRP PASS | Proposed 99.9% Monthly SLA (43.2m) vs RTO<=300s/RPO<=60s & Formula Teoretis 99.9975%',
    }, r2_md))

    # ==================================================================
    # LAPORAN 3 — PERTEMUAN 2: CONTAINERIZATION
    # ==================================================================
    r3_md = f"""# Laporan Pertemuan 2 — Containerization

**Proyek:** TEDUH Elastic Multi-Site Flash Sale E-Commerce (`teduh-multisite`, Revision 2 — `Cand 4a`)  
**Identitas Akademik:** Cloud Computing · Kelompok 1 (Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho) · Prodi Sistem Informasi · UIN Sunan Ampel Surabaya · Semester 5  
**NIM Anggota:** `[NIM Masing-Masing Anggota — Lengkapi Sebelum Penyerahan]`  
**Dosen Pengampu:** Pak Yasin (`[Nama Lengkap & Gelar Dosen]`)  
**Tanggal Kompilasi Teknis:** `26 November 2026` · **Tanggal Pengumpulan Resmi:** `[Tanggal Pengumpulan Resmi]`  

---

## 1. Realisasi Arsitektur Pertemuan 1 ke Orkestrasi Docker Compose Multi-Site

Pertemuan 2 menerjemahkan langsung spesifikasi Pertemuan 1 ke dalam definisi kontainer nyata di **`docker-compose.yml`** yang dipadukan dengan manifes shard dinamis **`docker-compose.shards.generated.yml`** hasil generator `topology.cjs`. Seluruh layanan dijalankan di dalam namespace proyek terisolasi **`teduh-multisite`** sehingga menjamin tidak menyentuh sedikit pun proyek terlindung mahasiswa sebelumnya (**`rapid-mind` `6` kontainer** dan **`manajemen-kost` `4` kontainer** yang diverifikasi tetap utuh pada state `exited`).

![Gambar 2.1 Arsitektur Kanonik Master Lengkap TEDUH Revision 2 (Implementasi Kontainer Default N=3)](../evidence/diagram_01_Arsitektur_Master_Lengkap.png)

## 2. Segmentasi `11` Jaringan Terisolasi & Inventaris `31` Kontainer (`5,632 MiB`)

Setiap domain kegagalan dipisahkan secara eksplisit melalui subnet bridge Docker sehingga kebocoran akses maupun uji pemadaman jaringan (`DR-R4-NET-ISOLATE`) berjalan akurat tanpa mengganggu host.

![Gambar 2.2 Segmentasi 11 Jaringan Docker & Envelope Memori Default 5,632 MiB (5.50 GiB)](../evidence/diagram_03_Container_Docker_dan_Jaringan.png)

**Tabel 2.1 — Inventaris Resmi `31` Kontainer Panjang-Umur (`N=3`) & Batas RAM Compose**

| Lapisan Layanan | Situs Jakarta | Situs Surabaya | Zona Recovery / Global | Batas RAM Compose (`docker-compose.yml`) |
|---|---|---|---|---|
| **Reverse Proxy Publik** | — | — | `global-router` (`nginx:1.28-alpine`) | `1 × 96 MiB` = **`96 MiB`** |
| **Ingress Per Situs** | `ingress-j` | `ingress-s` | — | `2 × 96 MiB` = **`192 MiB`** |
| **Stateless Node.js API** | `backend-j` (`2` awal, `1–6`) | `backend-s` (`2` awal, `1–6`) | — | `4 × 192 MiB` = **`768 MiB`** |
| **Pgpool-II 4.6.1 Router** | `pool-{{a,b,c}}-j` (`3` instans) | `pool-{{a,b,c}}-s` (`3` instans) | — | `6 × 128 MiB` = **`768 MiB`** |
| **PostgreSQL 16 Shard** | `pg-a-j` (Pri), `pg-b-j` (Sync), `pg-c-j` (Pri) | `pg-a-s` (Sync), `pg-b-s` (Pri), `pg-c-s` (Sync) | — | `6 × 448 MiB` = **`2,688 MiB`** |
| **Redis Session + Sentinel** | `redis-session-j`, `redis-sentinel-j` | `redis-session-s`, `redis-sentinel-s` | `redis-sentinel-r` | `2×64m` + `3×32m` = **`224 MiB`** |
| **Redis Catalog Cache** | `redis-cache-j` (`tmpfs`) | `redis-cache-s` (`tmpfs`) | — | `2 × 64 MiB` = **`128 MiB`** |
| **MinIO + Nginx Edge CDN** | `minio-j` (`256m`), `edge-j` (`64m`) | `minio-s` (`256m`), `edge-s` (`64m`) | `asset-admin` (`profile: asset-ops`) | `2×256m` + `2×64m` = **`640 MiB`** |
| **Scheduled Recovery** | — | — | `recovery-backup` (`30s` dump) | `1 × 128 MiB` = **`128 MiB`** |
| **TOTAL (`31` Kontainer)** | **`14` Kontainer** | **`14` Kontainer** | **`3` Kontainer** | **`5,632 MiB` (`5.50 GiB` = `35,5%` dari `15.48 GiB` VM RAM)** |

Berikut cuplikan konfigurasi aktual dari **`docker-compose.yml`** (`baris 1–12` dan `51–75`) yang membuktikan pembatasan memori, kebijakan healthcheck HTTP siap-layani (`/api/ready` & `/_global/live`), serta isolasi label domain kegagalan:

```yaml
x-backend-common: &backend-common
  build: ./backend
  image: teduh-backend:multisite
  mem_limit: 192m
  stop_grace_period: 12s
  restart: "no"
  healthcheck:
    test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:3000/api/ready').then(r=>{{if(!r.ok)process.exit(1)}}).catch(()=>process.exit(1))"]
    interval: 3s
    timeout: 2s
    retries: 20
```

## 3. Orkestrasi Sharding PostgreSQL, Pgpool-II Dynamic Split, & Pool `Cand 4a`

Di lapisan database, tidak ada satu server pun yang merangkap semua penulisan. Setiap situs berbicara ke 3 kontainer **`pool-<shard>-<site>`** (`process_management_mode = 'dynamic'`, `num_init_children = 64`, `min_spare_children = 12`, `max_spare_children = 24`, `max_pool = 2` sesuai **`infra/pgpool/entrypoint.sh`**) yang mengarahkan **`teduh-writer`** ke node Primary shard dan **`teduh-catalog`** ke Standby sinkron terdekat (`delay_threshold = 1048576`). Di sisi aplikasi (**`backend/src/api/multisite-shard-router.js` baris 104–174**), rute dihitung deterministik `O(1)` di memori Node.js tanpa memukul tabel pusat:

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

![Gambar 2.3 Topologi Database Write Sharding 4.096 Buket, SyncRep FIRST 1, & Pgpool-II R/W Split](../evidence/diagram_04_Sharding_Replikasi_Pgpool.png)

![Gambar 2.4 Jalur Checkout Atomik Cand 4a: Same-Shard Single TX vs Cross-Shard 1-RTT CTE](../evidence/diagram_05_Transaksi_Checkout_Idempotensi.png)

Sementara pasokan awal kanonik (`8` SKU = **`940` unit**) dibagi menjadi hak eksklusif per shard dan dijaga kekekalannya dengan protokol transfer asinkron dua fase:

![Gambar 2.5 Konservasi Hak Stok Disjoin 940 Unit & Protokol Transfer Dua Fase](../evidence/diagram_06_Escrow_Stok_dan_Redistribusi.png)

## 4. Verifikasi Kontainer, Fungsional Atomik, Sesi Redis Sentinel, & Runtime Final (`Q5`)

Seluruh mekanisme inti kontainer telah diverifikasi end-to-end baik pada fase **`C3–C5`** maupun pemeriksaan runtime final pasca-eksekusi **Q1 (`verify-c4.cjs`, unit test, Chrome E2E, & `verify-c13-final.cjs`)**:

**Tabel 2.2 — Hasil Terukur Uji Fungsional Kontainer & Integritas Storefront (`C3–C5` & `Q5`)**

| Suite / Uji Kontainer | Skenario Terukur yang Dijalankan | Hasil Faktual Tercatat | Status |
|---|---|---|---|
| **C3 Pgpool R/W Split (`verify-c3.cjs`)** | `SELECT inet_server_addr()` atas `teduh-catalog` vs `teduh-writer` + failover standby + burst `60` klien | **`15/15` kueri katalog ke Standby**, **`15/15` kueri writer ke Primary**; `streaming/sync` pada shard `a,b,c`; `pcp_attach_node` pulih; `0` error burst | **PASS** |
| **C4 & Q5 `verify-c4.cjs`** | `10` retry paralel `Idempotency-Key` sama, `409` konflik lintas-pembeli/shard, `USER_LIMIT`, `LOCAL_STOCK_UNAVAILABLE` vs `SOLD_OUT`, & balapan unit terakhir | Retry menghasilkan **`{c4['retryConcurrency']['created']}` `201 CREATED` + `{c4['retryConcurrency']['duplicates']}` `200 DUPLICATE`** (`{c4['retryConcurrency']['orderId']}`); seluruh konflik **`409`** exact; konservasi penuh **`940` unit (`0` oversell)** | **PASS** |
| **C5 Redis Sentinel HA (`c5-verification.json`)** | Henti mendadak `backend-j-1`, henti master `redis-session-j`, & `20` req katalog paralel (`stampede`) | **`0` putus sesi** (`teduh-sessions`, quorum `3/3` Sentinel failover **`{c5['sentinelSessionFailover']['failoverMs']:,} ms`**); `1` SQL MISS + `19` COALESCED; mode `BYPASS` aktif saat Redis cache dimatikan | **PASS** |
| **V5 Chrome E2E & Stack Akhir (`verify-c13-final.cjs`)** | Pengaktifan baku `stack.cjs up` (`31` kontainer sehat + daemon WMI persisten), unit test + Chrome E2E (`teduh-ms-scale` + `:8080`) & audit SQL final | **`31/31` kontainer `(healthy)`**, **`dbScalerDaemon.running: true` (PID `{c13_d['pid']}`)**, unit test **`13 pass / 2 skipped`** (guard mutasi live `checkout` + `12/12` `dr-ack-audit`), Chrome E2E **`PASS`**, `orders={c13['postE2EStats']['orders']}, spendable={c13['postE2EStats']['spendableTotal']}, sold={c13['postE2EStats']['soldTotal']}, mismatches=0`, scheduler `verified: {c13['scheduledBackupDaemon']['verified']}` (`{c13['scheduledBackupDaemon']['scheduleId']}`), **`10/10` kontainer terlindung `exited` utuh** | **PASS** |

- **Alur Startup & Shutdown Terkendali (`scripts/multisite/stack.cjs`):** Perintah `node scripts/multisite/stack.cjs up` memvalidasi topologi `N=3`, mengangkat `31` kontainer dengan gate `--wait`, lalu meluncurkan **`db-scaler.cjs daemon`** via `Invoke-CimMethod Win32_Process Create` (`method: win32_wmi_detached`) agar tetap berjalan lintas-subshell bersama *stale-PID cleanup* dan pencegahan instans ganda. Sebaliknya, `stack.cjs down` / `daemon-stop` menulis berkas sinyal `db-scaler.stop` agar daemon flush log `daemon_stop` dengan bersih sebelum menghentikan kontainer.

## 5. Bukti Antarmuka Nyata Storefront & Dashboard Monitor (`:8080`)

![Gambar 2.6 Storefront TEDUH Tampilan Desktop Memuat 8 Produk & URL Aset CDN](../evidence/ui_desktop_storefront.png)

![Gambar 2.7 Storefront TEDUH Responsif Mobile Mempertahankan Tata Letak Katalog & Keranjang](../evidence/ui_mobile_storefront.png)

![Gambar 2.8 Modal Checkout Alamat Snapshot Read-Only (Sesuai Lingkup P1) & Simulasi Pembayaran](../evidence/ui_checkout_modal.png)

![Gambar 2.9 Bukti Pembayaran UUID Ter-namespace Shard Pasca Konfirmasi 201 CREATED](../evidence/ui_invoice_receipt.png)

![Gambar 2.10 Dashboard Observabilitas Multi-Site Realtime Per Shard, Sesi & Status DR](../evidence/ui_monitor_dashboard.png)
"""
    reports.append(('03_P2_Containerization', {
        'meeting_label': 'Pertemuan 2 — Containerization',
        'title': 'Containerization Docker Multi-Site, Sharding Database, dan Integritas Transaksional',
        'subtitle': 'Orkestrasi 31 Kontainer (5.50 GiB), 11 Segmen Jaringan, Pgpool-II Dynamic R/W Split, Redis Sentinel, & Bukti Uji C3-C5 / Q5',
        'short_header': 'Pertemuan 2: Containerization',
        'honest_status': 'C2, C3, C4, C5 & Q5 PASS (31/31 Kontainer Sehat, Chrome E2E PASS 5.15s, 0 Oversell, Protected Projects Utuh)',
    }, r3_md))

    # ==================================================================
    # LAPORAN 4 — PERTEMUAN 3: STRESS TESTING DAN AUTOSCALING
    # ==================================================================
    r4_md = f"""# Laporan Pertemuan 3 — Stress Testing dan Autoscaling

**Proyek:** TEDUH Elastic Multi-Site Flash Sale E-Commerce (`teduh-multisite`, Revision 2 — `Cand 4a`)  
**Identitas Akademik:** Cloud Computing · Kelompok 1 (Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho) · Prodi Sistem Informasi · UIN Sunan Ampel Surabaya · Semester 5  
**NIM Anggota:** `[NIM Masing-Masing Anggota — Lengkapi Sebelum Penyerahan]`  
**Dosen Pengampu:** Pak Yasin (`[Nama Lengkap & Gelar Dosen]`)  
**Tanggal Kompilasi Teknis:** `26 November 2026` · **Tanggal Pengumpulan Resmi:** `[Tanggal Pengumpulan Resmi]`  

---

## 1. Tujuan, Metodologi Transaksional Jujur, & Arsitektur Master

Laporan Pertemuan 3 menyajikan evaluasi menyeluruh terhadap **autoscaling stateless backend, optimasi write-path database `Cand 4a`, skalabilitas terkontrol `2 vs 3 vs 4` shard, daemon elastisitas otonom (`db-scaler.cjs`), tangga beban `10–1,000 VU` + telemetri `F1`, pengujian empiris berskala 1 juta volume/kedatangan (`Q1`), serta pemodelan kapasitas bersyarat 1.000.000 pengguna (`F2 / Z2`)**.

Semua skenario beban dijalankan pada **`tests/multisite/multisite-bench.js`** dan **`tests/multisite/q1-million-bench.js`** dengan transaksi nyata (`POST /api/session/demo-login`, `GET /api/products`, `/assets/*`, dan `POST /api/flashsale/checkout` ber-header unik UUIDv4 `Idempotency-Key`), serta **memisahkan tegas latensi sukses `201 CREATED` (`coSucc p95`)** dari penolakan cepat bisnis (`409`) maupun replay (`200`), agar penolakan cepat tidak menyamarkan hambatan antrean tulis DB.

![Gambar 3.1 Arsitektur Kanonik Master Lengkap TEDUH Revision 2 Sebagai Subjek Uji Beban P3](../evidence/diagram_01_Arsitektur_Master_Lengkap.png)

## 2. Autoscaling Backend Stateless vs Database Write Bottleneck (`C8.6` & `Cand 3b`)

![Gambar 3.2 Arsitektur Autoscaling Stateless Backend & Dynamic DNS Resolver 5 Detik](../evidence/diagram_07_Autoscaling_Backend_Stateless.png)

Eksperimen membuktikan bahwa menskalakan container Express backend hanya menyelesaikan kemacetan apabila bottleneck terletak pada komputasi aplikasi:
1. **Beban CPU-Bound / Katalog (`C8.6`, `40` konkuren):** Peningkatan `backend-j/s` dari **`2+2 -> 3+3`** menaikkan throughput **`+81,1%` RPS**, dan kontainer baru tersambung otomatis via Nginx `resolve valid=5s` tanpa memutus sesi Redis.
2. **Beban Saturasi Tulis Database (`Cand 3b`, `1,000 VU`):** Saat bottleneck sudah berada pada lock baris dan antrean disk PostgreSQL, menaikkan replika backend `2+2 -> 3+3` **malah menurunkan order terkonfirmasi sebesar `-9,2%` (`5,900 -> 5,357` order)** karena memperbanyak antrean Pgpool dan *context switching* PostgreSQL.

## 3. Optimasi Write-Path `Cand 4a` (R2) & Eksperimen Terkontrol `2 vs 3 vs 4` Shard (R1)

Pemrofilan R2 membuktikan sumber latensi terbesar pada jalur *cross-shard* (~`66,7%` transaksi saat `N=3`) berasal dari 5 RTT *key-binding* yang berebutan slot dengan `writerPools`. Perbaikan **`Candidate 4a` (`Cand 4a`)**—memisahkan **`keyPools (max=4)`** dari **`writerPools (max=6)`** dan memadatkan prapengesahan menjadi **1-RTT CTE SQL**—memberikan lonjakan besar pada uji standar `500 VU` (`40/60` multi-item):

![Gambar 3.3 Pemrofilan Komponen R2 & Kinerja Cand 4a vs Pra-Optimasi (500 VU)](../evidence/chart_6_r2_cand4a_profile.png)

![Gambar 3.4 Ringkasan Siklus Optimasi C9 (Cand 1 -> Cand 3a -> Counterexample Cand 3b)](../evidence/chart_1_c9_optimization.png)

- **Throughput `500 VU` `C-standard`:** Throughput jendela aktif k6 meningkat **`+21,32%`** (`187,39 -> 227,34` `conf/s`), sedangkan throughput *wall-clock* runner meningkat **`+22,18%`** (`{r2_pre['throughput']['confirmedPerSec']:.2f} -> {r2_4a['throughput']['confirmedPerSec']:.2f} conf/s`, `p95` membaik, **`0,00%` tech error**; dua definisi jendela pengukuran tersebut dicatat berdampingan sesuai audit Z2/F2).
- **Pemangkasan Latensi Internal:** Waktu rata-rata transaksi **cross-shard** turun **`1,724,58 -> 926,00 ms`**, dan **same-shard** turun **`970,58 -> 508,62 ms`**.

Pada eksperimen R1 terkontrol **`2 vs 3 vs 4` shard** (`500 VU`, stok awal `940` unit & workload identik), penambahan shard meredakan antrean lock per shard (*checkout p95* membaik pada anggaran inkremental `448 MiB`/node: **`3,329,74 -> 3,121,69 -> 2,813,19 ms`**), tetapi **waktu `WAL fsync` disk justru memanjang (`2,91 -> 4,01 -> 4,67 ms/commit`; dan `3,11 -> 4,68 ms` pada variasi inkremental)** karena seluruh database masih berbagi **satu perangkat SSD fisik (`sdd`)**.

![Gambar 3.5 Perbandingan Skalabilitas Terkontrol 2, 3, dan 4 Shard (Anggaran Tetap vs Inkremental)](../evidence/chart_5_r1_shard_scaling.png)

## 4. Elastisitas Database Otonom (`db-scaler.cjs`) & State Machine Migrasi

![Gambar 3.6 Kontroler Elastisitas Otonom db-scaler.cjs (Di Luar Request Path) & Transaksi Migrasi](../evidence/diagram_08_Elastisitas_Database_dan_Migrasi.png)

![Gambar 3.7 Ringkasan Siklus Elastisitas N=3->4->3->2->3 & Uji Bencana DRP](../evidence/chart_4_c8_c11_elasticity_dr.png)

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

- **Operasional Otonom `daemon` Persisten (`V5` Diperbaiki):** Pada fase **V5**, cacat siklus hidup lama (`ctx.root` kosong & `detached` child terhenti saat subshell Windows keluar) diperbaiki lewat peluncur terpisah **`win32_wmi_detached`** + pengecekan command line PID + kunci eksekusi `db-scaler.lock.json` + penghentian bersih `db-scaler.stop`. Dalam verifikasi terpisah **`v5-daemon-scale.json`** (`teduh-ms-scale`), daemon eksternal PID `{v5['daemonLaunch']['pid']}` lulus pemeriksaan *stale-PID cleanup* & blokir ganda, otomatis mengeksekusi **`SCALE_OUT 3 -> 4(d)`** saat beban live mencapai **`97,97%` DB CPU & `233,09` orders/detik** (`4.920` total order, `0` selisih stok), lalu otomatis **`SCALE_IN 4 -> 3`** saat jeda (`auditOk: true`), melengkapi uji terdahulu `R1` (`3->4->3`, `7` order pada shard `d`) dan `C8.4` (`3->4->3->2->3`). *(Saat runtime default aktif sekarang, `stack.cjs ps` terkonfirmasi menjaga PID **`{c13_d['pid']}`** terus berdetak `running: true`.)*

## 5. Tangga Konkurensi `10–1,000 VU`, Telemetri F1, & Penetapan Jujur `C10 = PARTIAL`

> [!IMPORTANT]
> **`200 VU` merupakan tingkat concurrency steady-state tertinggi yang telah diuji dan memenuhi target `<= 1.000 ms` pada workload checkout intensif (`C-standard 40/60`) tersebut.** Angka tersebut bukanlah batas mutlak mesin ataupun jaminan kondisi *cold-start*. Sebaliknya, pada **`1,000 VU` unthrottled**, uji dinyatakan **`PARTIAL` secara jujur** karena `coSucc p95` melewati ambang `1.000 ms` akibat saturasi disk tunggal `sdd`.

**Tabel 3.1 — Matriks Terukur Tangga Kinerja `Cand 4a` (`< 1 ms` LAN Lokal, `3` Shard)**

| Skenario / Run | Concurrency & Beban | K6 `conf/s` | Wall `conf/s` | `coSucc p95` (ms) | `cat p95` (ms) | Tech Err % | Status Gate (`<= 1,000 ms`) |
|---|---|---:|---:|---:|---:|---:|---|
| `r3-ladder-200vu` (`C-std 40/60`) | `200 VU` (~`34,4s` hangat) | **`{l200['k6ConfPerSec']:.2f}`** | **`{l200['wallConfPerSec']:.2f}`** | **`{l200['coSuccessP95Ms']:.2f}`** | `{l200['catP95Ms']:.2f}` | **`0.00%`** | **LOLOS** (`8,285/8,484` = `97,65%`) |
| `f1-cand4a-repeat-200vu-r1` | `200 VU` (run dingin awal) | `{f1_200_r1['throughput']['k6ConfirmedPerSec']:.2f}` | `{f1_200_r1['throughput']['confirmedPerSec']:.2f}` | **`{f1_200_r1['latencyMs']['checkoutSuccess']['p95']:.2f}`** | `{f1_200_r1['latencyMs']['catalog']['p95']:.2f}` | `0.00%` | Ekor *cold-start* `> 1s` (`82,2%` CPU) |
| `f1-cand4a-repeat-200vu-r2 / r3` | `200 VU` (hangat ulang) | `213,28 / 220,95` | `203,35 / 214,19` | **`898,04 / 814,78`** | `24,8–33,6` | **`0.00%`** | **LOLOS HANGAT** (`7,371` & `7,681` order) |
| `f1-cand4a-qual-225vu` | `225 VU` / `30s` | `{q225['throughput']['k6ConfirmedPerSec']:.2f}` | `{q225['throughput']['confirmedPerSec']:.2f}` | **`{q225['latencyMs']['checkoutSuccess']['p95']:.2f}`** | `{q225['latencyMs']['catalog']['p95']:.2f}` | `0.00%` | **TIDAK LOLOS** (`> 1.000 ms`) |
| `f1-cand4a-qual-250vu` | `250 VU` / `30s` | `{q250['throughput']['k6ConfirmedPerSec']:.2f}` | `{q250['throughput']['confirmedPerSec']:.2f}` | **`{q250['latencyMs']['checkoutSuccess']['p95']:.2f}`** | `{q250['latencyMs']['catalog']['p95']:.2f}` | `0.00%` | **TIDAK LOLOS** (`> 1.000 ms`) |
| `r3-1000vu-browse` (`100/0` baca) | `1,000 VU` / `30s` | — (`{l_browse['rps']:.1f} rps`) | — | — | **`{l_browse['catP95Ms']:.2f}`** | `0.00%` | **LOLOS BACA** |
| `f1-cand4a-1000vu-60s` (`C-std 40/60`) | `1,000 VU` / `60s` | **`{f1_b['k6ConfirmedPerSec']:.2f}`** | **`{f1_b['confirmedPerSec']:.2f}`** | **`{f1_l['checkoutSuccess']['p95']:.2f}`** | `{f1_l['catalog']['p95']:.2f}` | **`{f1_e['pct']:.2f}%`** | **`PARTIAL`** (`13,105/13,846 = 94,65% < 95%`, `auditOk: true`) |
| `r3-1000vu-cstd-r2` & `chotskew-r1` | `1,000 VU` (uji ulang & skew 80%) | `176,1–195,9` | `173,3–191,8` | `4,877–7,303` | `97,1–171,3` | `0,88–2,99%` | Sub-95% valid ratio (`94,64%` akibat `673` `503` pada `r2`; `88,68%` akibat `1,471` penolakan bisnis jujur pada `skew`) |
| `r3-race-50vs500` & `waiting-room` | Balapan `50` unit / `limit_req 429` | — / `{l_wr['k6ConfPerSec']:.2f}` | — | — / `{l_wr['checkoutSuccessP95Ms']:.2f}` | — / `{l_wr['catalogP95Ms']:.2f}` | `0%` / `37,02%` | Race: `{l_race['confirmedOrders']}` sukses / `{l_race['rejected409']}` `409` / `0` oversell; WR: `{l_wr['waitingRoom429Count']:,}` `429` + `91` checkout `503` (`{l_wr['admittedCreatedOrders']:,}` order) |

![Gambar 3.8 Tangga Konkurensi 10-1,000 VU Cand 4a & Penilaian Rate-Limiting Tepi (R3)](../evidence/chart_7_r3_ladder_waiting_room.png)

![Gambar 3.9 Profil Latensi 10-1,000 VU & Perbandingan Beban R3](../evidence/chart_2_c10_ladder_latency.png)

![Gambar 3.10 Telemetri F1: Penolakan Jujur Kandidat F1-C1/C2/C3 & Bukti Bottleneck SSD sdd](../evidence/chart_10_f1_telemetry_bottleneck.png)

Pada fase **F1**, seluruh tiga kandidat lanjutan (**`F1-C1`**, **`F1-C2`** [yang hanya mengurangi SQL round trip `reserveKeyExternal` pada key shard], dan **`F1-C3`** [group commit WAL]) **ditolak** karena memicu `3,72%` error (`F1-C1`) atau menaikkan latensi lantai `200 VU` di atas `1.000 ms` (`1,038,5 ms` dan `1,207,3 ms`), sehingga **`Cand 4a` tetap dipertahankan**. Timestamp tepat kemunculan error `503` pertama di `r3-cstd` dicatat sebagai `Unavailable` karena berkas aliran `.ndjson` mentah tidak disimpan di `.gitignore`.

## 6. Pengujian Empiris Skala 1 Juta & Audit Reproduksibilitas V4 (`Q1` & `V4`)

Untuk membedakan secara jujur **eksekusi beban bervolume 1 juta** dari **pencapaian tepat 1.000.000 pengunjung dalam tenggat waktu keras (`600 s` / `20 menit`)** di atas satu host laptop, bagian ini menyandingkan seri awal **`Q1` (`teduh-ms-q1`)** dengan eksperimen ulang teraudit **`V4` (`teduh-ms-q1-v4`, `v4-summary.json`)**:

![Gambar 3.11 Audit Reproduksibilitas Q1 vs V4 & Beban Operasional (N=3 -> 4 Otonom)](../evidence/chart_11_q1_million_tests.png)

**Tabel 3.2 — Matriks Terukur Q1 Awal vs Uji Ulang V4, Beban Operasional, Stok `940`, & Commit-in-Doubt**

| Eksperimen (`Q1 / V4`) | Konfigurasi & Jadwal Kedatangan | Reqs (`RPS`) | Pengunjung Selesai (`Pre-Deadline`) vs Drop | `coSucc p95` / Err % | Pencapaian Target & Integritas |
|---|---|---:|---|---|---|
| **`Q1 T1` `1M` HTTP Reqs** | `160 VU`, `70/20/5/5` (`{q1_t1['elapsedSec']:.2f}s`) | **`{q1_t1['k6HttpReqs']:,}`** (`{q1_t1['k6Rps']:,}/s`) | `{q1_t1['iterationsCompleted']:,}` iterasi; **`{q1_t1['checkoutCreated']:,}`** order; `0` drop | **`{q1_t1['latencyMs']['checkoutSuccess']['p95']} ms`** / `{q1_t1['techErrorPct']:.2f}%` | **Tercapai `1,05M` req**, `auditOk: true` |
| **`Q1 T2` Awal (`1M` Vis.)** | `200 VU` unik (`1%` beli; `{q1_t2['elapsedSec']:.2f}s`) | **`{q1_t2['k6HttpReqs']:,}`** (`{q1_t2['k6Rps']:,}/s`) | `1.000.000` mulai / **`{q1_t2['visitorsCompleted']:,}` selesai** (`{q1_t2['visitorsFailed']}` fail) | **`{q1_t2['latencyMs']['checkoutSuccess']['p95']} ms`** / `0.00%` | Run awal tinggi; `42` `5xx`, `auditOk: true` |
| **`V4 T2` Repeat (`20m` Cap)** | `200 VU`, ID deterministik `v4-000000..` (`{v4_t2['elapsedSec']:.1f}s`) | `{v4_t2['k6HttpReqs']:,}` (`{v4_t2['k6Rps']:.1f}/s`) | **`{v4_t2['visitorsCompleted']:,}` (`0` gagal, checksum partisi tepat)**; **`{v4_t2['droppedIterations']:,}` drop batas `20m`** | **`{v4_t2['latencyMs']['checkoutSuccess']['p95']} ms`** / **`0.00%`** | **PARTIAL (Variansi Host)** — bukti jujur `20m` cap |
| **`Q1 T3` Awal (`1,667/s`)** | `1,667/s × 600s` (`maxVUs=800`, `backups=no`) | `{q1_t3_ev['k6HttpReqs']:,}` (`{q1_t3_ev['k6Rps']:,}/s`) | `{q1_t3_ev['visitorsCompleted']:,}` / `1,000,200` jadwal (**`{q1_t3_ev['droppedIterations']:,}` drop**); `9,923` order | **`{q1_t3_ev['latencyMs']['checkoutSuccess']['p95']} ms`** / `0.00%` | Belum tembus penuh `1M/600s` (`99,21%`) |
| **`V4 T3` Exact (`5.000/3s`)** | Tepat **`5,000/3s × 600s = 1,000,000`** (`maxVUs=1,100`) | `{v4_t3b['k6HttpReqs']:,}` (`{v4_t3b['k6Rps']:.1f}/s`) | **`{v4_t3b['preDeadlineCompleted']:,}` `<=600s`** (`{v4_t3b['visitorsCompleted']:,}` tot); **`{v4_t3b['droppedIterations']:,}` drop** | `2,539.85 ms` / `{v4_t3b['techErrorPct']}%` | **TIDAK capai `1M` dlm `600s`** (`auditOk: true`, `0` corrupt) |
| **`V4 T3` Ops Overhead** | Sama (`5,000/3s × 600s`) + **`FLASH_BACKUP=yes (30s)`** + **`db-scaler`** | `{v4_t3o['k6HttpReqs']:,}` (`{v4_t3o['k6Rps']:.1f}/s`) | **`{v4_t3o['preDeadlineCompleted']:,}` `<=600s`**; `{v4_t3o['droppedIterations']:,}` drop; **`3,201` order** | `2,300.97 ms` / `{v4_t3o['techErrorPct']}%` | **Otonom `3->4(d)`** (`789` order di `d`, `3` dump `verified=4`) |
| **`Q1 T4` Overload `1,500 VU`** | Ramp `100->1,500->100 VU` (`{q1_t4_ov['elapsedSec']:.2f}s`) | `{q1_t4_ov['k6HttpReqs']:,}` | `19,714` HTTP / **`19,721` DB** (**`7` timeout commit-doubt**) | `5,700.26 ms` / `{q1_t4_ov['techErrorPct']}% -> 0%` | Degradasi terkendali + pulih drain, `auditOk: true` |
| **`V4` Scarcity Arrival `940`** | `600/s × 15s` ke pasokan kanonik **`940` unit** | `{v4_sc['k6HttpReqs']:,}` (`{v4_sc['k6Rps']:.1f}/s`) | **`{v4_sc['checkoutCreated']}` order sukses** + **`{v4_sc['bizRejects']}` tolak `409`** (`{v4_sc['bizSoldOut']}` `SOLD_OUT`, `{v4_sc['bizLocalStock']}` `LOCAL`) | `1,386.74 ms` / `{v4_sc['techErrorPct']}%` | **`0` oversell**, konfirmasi atomik stok langka |
| **`V4` Commit-in-Doubt Proof** | **`5/5` pemutusan paksa TCP `25 ms`** di tengah commit + retry UUID | `5` percobaan | **`5/5` ter-commit diam di DB (`+1`)** -> retry key sama membalas **`200 DUPLICATE`** | Idempoten eksak | **`100%` single-debit terjaga** (`0` kunci ganda) |

**Kesimpulan Jujur `Q1 + V4`:** Eksperimen membuktikan bahwa meskipun host lokal pernah menuntaskan `1.049.982` HTTP request (`T1`) serta `999.958` (`T2`) / `992.258` (`T3`) di run awal, **pengulangan V4 secara jujur membuktikan batas variansi host lokal dan saturasi antrean sehingga target eksak `1.000.000` pengunjung di bawah `600 detik` belum tercapai konsisten pada 1 laptop (`C10 = PARTIAL` dipertahankan)**. Di sisi positif, integritas database (`0` oversell pada stok langka `940`, **`5/5` rekonsiliasi commit-in-doubt**, dan pemisahan **`SCALE_OUT 3->4` + backup terjadwal `30s`** di tengah beban V4 Ops Overhead) berjalan `100%` bersih (`auditOk: true`).

## 7. Model Kapasitas Bersyarat 1.000.000 Pengguna (`16 ms` WAN SyncRep & Audit Z2/F2)

![Gambar 3.12 Tangga Kualifikasi 16 ms WAN SyncRep & Pemodelan Cluster Berskala 1 Juta Pengguna](../evidence/chart_9_r5_wan_1m_model.png)

> [!CAUTION]
> **Keterbatasan Model Skala Penuh (Koreksi Wajib Z2/Q2):** Angka sizing cluster `S1–S4` di bawah ini adalah **estimasi kapasitas bersyarat; belum divalidasi melalui deployment nyata pada skala tersebut**. Selain itu: (1) uji `100 VU` @ `16 ms` WAN hanya berjalan `1` kali (*single-trial*), sementara `10 VU` mengalami lonjakan awal `1,346,07 ms`; (2) kapasitas login `150 req/s/backend` adalah asumsi analitik scrypt/Redis, bukan hasil stress test terisolasi `/demo-login`; (3) **`multisite-shard-router.js` (`baris 104–119`) membuka `3` objek `pg.Pool` per shard per backend (`14` slot/shard/backend) terhadap Pgpool `num_init_children = 64`**, sehingga melewati skala `S1` (`17,280` objek pool; `420` slot/Pgpool) arsitektur **wajib** memakai arsitektur berbasis *cell* dan **PgBouncer di depan lapisan pooling** (bukan di belakang Pgpool!).

Dengan menyuntikkan RTT WAN realistis **`16 ms` pada `SyncRep FIRST 1` (`teduh-wan-proxy`)**, jangkar teruji sub-1-detik berada pada **`20 VU` (`35,82 conf/s`, `coSucc p95 = 163,29 ms <= 1,000 ms`, `0,00%` error)** atau **`9,55 confirmed orders/detik/shard`** (utilisasi aman `80%` & margin `1,30×`):

**Tabel 3.3 — Estimasi Bersyarat Kebutuhan Cluster `S1–S4` Menuju 1.000.000 Pengguna (`F2 / Z2`)**

| Skenario (`1.000.000` Populasi) | Beban Puncak Asumsi | Estimasi Shard Wajib (`@9,55/s`) | Estimasi Backend Total (`J+S`) | Min Buket Power-of-2 Usulan | Catatan & Kondisi Implementasi |
|---|---|---|---|---|---|
| **`S1`:** 1M Pengunjung Event `10m` | `{f2_d1['peakWritesPerSec']:,}` conf/s (`{f2_d1['readsPerSec']:,}` read/s) | **`{f2_s1['shardsRequired']:,}`** (`[69, 152]`) | **`{f2_s1['expressBackendsTotal']:,}`** (`30+30`) | **`{f2_s1['virtualBucketCount']:,}`** | Estimasi bersyarat; perlu multi-node NVMe terpisah & *upstream proxy multiplexing*. |
| **`S2`:** 1M Concurrent + *Proposed Waiting Room* | **`{f2_d2['peakWritesPerSec']:,}`** conf/s (cap token edge) | **`{f2_s2['shardsRequired']:,}`** (`[138, 304]`) | **`{f2_s2['expressBackendsTotal']:,}`** (`215+215`) | **`{f2_s2['virtualBucketCount']:,}`** | **Catatan:** `limit_req` (`429`) pada Nginx saat ini hanyalah rate-limiter, *belum* FIFO *waiting room* penuh. |
| **`S3`:** 1M Concurrent Tanpa Batas (`5s` pacing) | `{f2_d3['peakWritesPerSec']:,}` conf/s | **`{f2_s3['shardsRequired']:,}`** (`[2.831, 6.639]`) | **`{f2_s3['expressBackendsTotal']:,}`** (`472+472`) | **`{f2_s3['virtualBucketCount']:,}`** | Memicu `{f2_s3['poolInstantiationFormula']['totalPoolObjectsCluster']:,}` objek `pg.Pool` tanpa *cell routing* -> rancangan bersyarat. |
| **`S4`:** 1M Bot Agresif (`0,25s` think time) | `{f2_d4['peakWritesPerSec']:,}` conf/s | **`{f2_s4['shardsRequired']:,}`** (`[34.935, 89.610]`) | **`{f2_s4['expressBackendsTotal']:,}`** (`4.057+4.057`) | **`{f2_s4['virtualBucketCount']:,}`** | Tidak layak secara ekonomis -> membuktikan perlunya *Edge WAF, Rate-Limit, & Waiting Room*. |
"""
    reports.append(('04_P3_Stress_Testing_dan_Autoscaling', {
        'meeting_label': 'Pertemuan 3 — Stress Testing dan Autoscaling',
        'title': 'Stress Testing, Autoscaling Elastis, Eksperimen 1M (Q1), dan Model Kapasitas Bersyarat',
        'subtitle': 'Optimasi Cand 4a (+22.2%), Eksperimen R1 Shard Scaling, db-scaler 3<->4, Tangga 200-1,000 VU (PARTIAL Jujur), Uji Q1 T1-T4, & Jangkar 16ms WAN',
        'short_header': 'Pertemuan 3: Stress Testing & Autoscaling',
        'honest_status': 'R1, R2, R3, Q1 & F2 PASS | C10 / F1 Jujur PARTIAL (Sub-1s Write Steady-State Teruji 200 VU; Model 1M Bersyarat Belum Dideploy Penuh)',
    }, r4_md))

    # ==================================================================
    # LAPORAN 5 — PERTEMUAN 4: DISASTER RECOVERY TEST DAN RESTORE
    # ==================================================================
    r5_md = f"""# Laporan Pertemuan 4 — Disaster Recovery Test dan Restore

**Proyek:** TEDUH Elastic Multi-Site Flash Sale E-Commerce (`teduh-multisite`, Revision 2 — `Cand 4a`)  
**Identitas Akademik:** Cloud Computing · Kelompok 1 (Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho) · Prodi Sistem Informasi · UIN Sunan Ampel Surabaya · Semester 5  
**NIM Anggota:** `[NIM Masing-Masing Anggota — Lengkapi Sebelum Penyerahan]`  
**Dosen Pengampu:** Pak Yasin (`[Nama Lengkap & Gelar Dosen]`)  
**Tanggal Kompilasi Teknis:** `26 November 2026` · **Tanggal Pengumpulan Resmi:** `[Tanggal Pengumpulan Resmi]`  

---

## 1. Eksekusi Empiris Cetak Biru DRP Pertemuan 1 (`02_P1_Disaster_Recovery_Plan`)

Laporan Pertemuan 4 ini membuktikan secara langsung di atas kontainer Docker setiap skenario dan target pemulihan yang sebelumnya dirancang dalam **`02_P1_Disaster_Recovery_Plan.docx`** (**`DR-S01` s/d `DR-S09`**, **`DR-C01` s/d `DR-C05`**, serta seluruh uji destruktif terisolasi **`R4` pada namespace `teduh-ms-r4`**). Setelah verifikasi selesai, namespace uji sementara dibersihkan tuntas sedangkan tumpukan operasional `teduh-multisite` beserta **`10/10` kontainer proyek terlindung dan kedua cadangan `.dump` di `backups/` terbukti utuh 100%**.

![Gambar 4.1 Arsitektur Kanonik Master Lengkap TEDUH Revision 2 Pada Lingkup Uji Failover Multi-Site](../evidence/diagram_01_Arsitektur_Master_Lengkap.png)

## 2. State Machine Kegagalan Situs Penuh, Hard Fencing (`exit 78`), & `pg_rewind`

Untuk menjawab masalah kritis *split-brain* ketika situs yang padam kembali menyala, **`ha-coordinator.cjs`** dan **`backup-manager.cjs`** mengeksekusi transaksi koordinasi terkunci (**`topology.lock`**): menulis pagar **`.fenced` (`exit code 78`)** sebelum mempromosikan Sync Standby di situs hidup, lalu mewajibkan **`pg_rewind`** terhadap timeline baru sebelum situs lama boleh di-*attach* ulang sebagai Sync Standby via PCP.

![Gambar 4.2 State Machine Kegagalan Situs & Pencegahan Split-Brain (.fenced exit 78 -> pg_rewind)](../evidence/diagram_10_Kegagalan_Situs_Fencing_Failback.png)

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

## 3. Uji Pemulihan Total Dual-Site (`DR-S09`, `R4-FULL-1/2`) & Kontrol Negatif Wajib `DR-S07`

![Gambar 4.3 Alur Rekonstruksi Total Dual-Site Dengan Replay WAL vs Kontrol Negatif Tanpa WAL (DR-S07)](../evidence/diagram_11_Pemulihan_Total_Dual_Site.png)

![Gambar 4.4 Perbandingan Terukur RTO Seluruh Skenario R4 & Kontras RPO Kontrol Negatif DR-S07](../evidence/chart_8_r4_dr_complete.png)

**Tabel 4.1 — Matriks Terukur Skenario Disaster Recovery & Linimasa Kejadian (`C7`, `C11`, `R4`)**

| Skenario (`P1 -> P4`) | Gangguan yang Disuntikkan & Cakupan Situs | Linimasa Terukur (`T0 -> T1 Pulih -> T2 Protected`) | RTO / RPO Terukur | Integritas Data & Verifikasi ACK |
|---|---|---|---|---|
| **Henti Penuh Jakarta (`C7`)** | Seluruh kontainer situs Jakarta dimatikan saat checkout aktif berjalan | `T0` Stop -> Promosi + Fencing **`43,627 ms` (`43,6s`)** -> `pg_rewind` failback **`101,587 ms`** -> `T2 PROTECTED` | **RTO `43,6s`**, **RPO `0s`** | `ordersPlacedDegraded: 3`, `ordersPlacedProtected: 2`, `0` order hilang, `113` entri `ha-journal.jsonl`, **`.fenced exit 78 PASS`**. |
| **Henti Penuh Surabaya (`C7`)** | Seluruh kontainer situs Surabaya dimatikan simetris | `T0` Stop -> Failover ke Jakarta **`37,423 ms` (`37,4s`)** -> `pg_rewind` failback **`78,945 ms`** -> `T2 PROTECTED` | **RTO `37,4s`**, **RPO `0s`** | Membuktikan simetri penuh dua arah Jakarta <-> Surabaya. |
| **`DR-R4-ALL-BE-DOWN` (`V2`)** | Semua container Express di Jakarta (`backend-j-1/2`) dimatikan serentak saat trafik | `T0` Kill -> Global Router reroute -> **`{sc_allbe['rtoSeconds']}s`** pulih | **RTO `{sc_allbe['rtoSeconds']}s`**, `0` lost (`{sc_allbe['ackedVerified']}/{sc_allbe['ackedVerified']}`) | **`{sc_allbe['ackedVerified']}/{sc_allbe['ackedVerified']}`** full-snapshot ACK utuh (`{sc_allbe['mismatches']}` mismatch), sesi Redis tetap valid. |
| **`DR-R4-NET-ISOLATE` (`V2`)** | Pemutusan **`{sc_net['disconnectedEdgesCount']}` titik jaringan** + percobaan boot primary terpartisi | `T0` Cut -> Fence & promosi **`{sc_net['failoverRtoSec']}s`** -> Boot ditolak **`exit {sc_net['fencedOldPrimaryExitCode']}`** -> Rejoin `pg_rewind` | **RTO `{sc_net['failoverRtoSec']}s`**, `0` lost (`{sc_net['ackedVerified']}/{sc_net['ackedVerified']}`) | **`{sc_net['ackedVerified']}/{sc_net['ackedVerified']}`** full-snapshot ACK terverifikasi utuh (`0` mismatch), `0` split-brain write. |
| **`DR-R4-CRASH-PROV-RETIRE` (`V2`)** | Kill koordinator tepat pada fase `sync_init` dan `drained_buckets` | Crash -> Baca journal + `topology.lock` -> Lanjutkan state aman | Pulih Otomatis | `auditOk: true`, shard akhir `a,b,c`, konservasi stok `0` selisih setelah resume. |
| **`DR-R4-SCHED-RESTORE` (`V2`)** | Pulihkan ke volume bersih langsung dari `.dump` terjadwal `30s` (`{sc_sched['scheduleId']}/a.dump`) | `T0` Wipe shard A -> `pg_restore` -> Verifikasi payload penuh **`{sc_sched['rtoSeconds']}s`** | **RTO `{sc_sched['rtoSeconds']}s`** | **`{sc_sched['shardAAcksVerified']}/{sc_sched['preDestroyShardAOrders']}`** full-snapshot ACK shard A kembali utuh (`0` missing, `{sc_sched['mismatches']}` mismatch). |
| **`DR-R4-SHARD-PAIR-WAL-PASS` (`V2`)** | Pemusnahan ke-2 salinan shard A + rebuild `basebackup` + **WAL replay ON** | `T0` Destroy Pair -> Basebackup + WAL replay -> **`{sc_pair['rtoSeconds']}s`** pulih | **RTO `{sc_pair['rtoSeconds']}s`**, `0` lost (**bound `{sc_pair['temporalRpoBoundSeconds']}s`**) | `{sc_pair['preCutShardAVerified']}` pre-cut + `1` post-cut WAL order `{sc_pair['postCutOrderId']}` utuh (`0` mismatch) (**Kontras Positif**). |
| **`DR-S07` (Kontrol Negatif Wajib)** | Pemusnahan ke-2 salinan shard A + restore cut **`walReplay: false`** | `T0` Destroy Pair -> Restore cut saja -> **`85s`** -> Hilang transaksi pasca-cut (**`117s`**) | RTO `85s`, **RPO `117s > 60s (FAIL)`** | **Dipertahankan jujur sebagai Kontrol Negatif**: membuktikan snapshot tanpa `/recovery-wal` melanggar SLA `RPO <= 60s`. |
| **`DR-R4-DUAL-SITE-FULL-1` (`V2`)** | `rm -f` **`27` kontainer & `14` volume** (semua DB A/B/C, MinIO, Redis, Ingress J+S) | Cut `{sc_full1['cutAgeAtT0Seconds']}s` sblm `T0` -> Infra `{sc_full1['infraRestoreSeconds']}s` -> DB+WAL `{sc_full1['dbRestoreSeconds']}s` -> Service **`{sc_full1['serviceRtoExactSeconds']}s`** -> BizOp `{sc_full1['firstBusinessOpSeconds']}s` | **RTO `{sc_full1['serviceRtoExactSeconds']}s`**, `0` lost (**bound `{sc_full1['temporalRpoBoundSeconds']}s`**) | **`{sc_full1['preCutOrdersVerified']:,}` pre-cut + `{sc_full1['postCutWalOrdersRecovered']}` post-cut WAL = `{sc_full1['totalRecoveredBeforeReplay']:,}`** full-snapshot ACKs **pra-replay** (`0` missing/`0` mismatch/`0` dup/`0` unaccounted, `200 DUPLICATE`, MinIO `28/28`). |
| **`DR-R4-DUAL-SITE-FULL-2` (`V2`)** | Pengulangan independen kedua pemusnahan total **`27` kontainer & `14` volume** J+S | Cut `{sc_full2['cutAgeAtT0Seconds']}s` sblm `T0` -> Infra `{sc_full2['infraRestoreSeconds']}s` -> DB+WAL `{sc_full2['dbRestoreSeconds']}s` -> Service **`{sc_full2['serviceRtoExactSeconds']}s`** -> BizOp `{sc_full2['firstBusinessOpSeconds']}s` | **RTO `{sc_full2['serviceRtoExactSeconds']}s`**, `0` lost (**bound `{sc_full2['temporalRpoBoundSeconds']}s`**) | **`{sc_full2['preCutOrdersVerified']:,}` pre-cut + `{sc_full2['postCutWalOrdersRecovered']}` post-cut WAL = `{sc_full2['totalRecoveredBeforeReplay']:,}`** full-snapshot ACKs **pra-replay** (`0` missing/`0` mismatch/`0` dup/`0` unaccounted, `200 DUPLICATE`, `auditBeforeReplayOk: true`). |

## 4. Perbaikan Audit V1–V3 Atas Keterbatasan Uji & Pelaporan Sebelumnya (`preCutOrdersVerified: 0` & `rpoSeconds: 0`)

> [!IMPORTANT]
> **Transparansi Audit Teknik (`V1–V3`):**
> Laporan ini memperbarui temuan historis `r4-dr-verification.json` (`103s/105s`, `preCutOrdersVerified: 0`, dan `rpoSeconds: 0`) dengan eksekusi ulang ketat `V2` (`r4-dr-v2-verification.json`) setelah memperbaiki tiga keterbatasan pengujian pada skrip verifikator:
> 1. **Keterbatasan SQL Reconstruction & Omission `mismatches`:** Sebelumnya, `verify-r4-dr.cjs` & `verify-c11-dr.cjs` memuat `preCutOrders` kembali dari Postgres tanpa `.snapshot` klien HTTP (`preCutOrdersVerified: 0`) dan melewati pengecekan `cmpPre.mismatches.length` saat `assert`. Kini `assertRecoveryAcknowledgements` (`scripts/dr-ack-audit.cjs`) dilindungi `12/12` uji regresi serta `5/5` self-test injeksi korup — membuktikan modifikasi 1 rupiah nominal, `user_id`, `product_id`, `qty`, kunci duplikat, ataupun himpunan kosong langsung menggagalkan uji.
> 2. **Ekspor Ledger Eksternal NDJSON Pra-Replay (`acks-all.ndjson`..`acks-uncommitted.ndjson`):** Untuk `FULL-1` (`2.543 + 70 = 2.613`) dan `FULL-2` (`3.037 + 70 = 3.107`), 100% pesanan dibangun dari ACK HTTP `201 CREATED` nyata, diaudit sebelum replay `200 DUPLICATE` pertama kali dijalankan (`pre-replay-audit.json`), serta mengekspor `acks-all.ndjson`, `acks-pre-cut.ndjson`, `acks-post-cut.ndjson`, `acks-uncertain.ndjson`, `acks-rejected.ndjson`, dan `acks-uncommitted.ndjson` (dengan **41 percobaan in-flight** saat simulasi kill/disconnect awal terekam bersih dan **0 baris tak terjelaskan** di DB).
> 3. **Pelaporan Jujur RPO (`temporalRpoBoundSeconds`) & Fase RTO:** Pengisian statis `rpoSeconds: 0` dihilangkan sepenuhnya dan diganti batas atas terukur antara ACK terakhir pra-`T0` dengan detik injeksi `T0` (**17,02 s pada FULL-1** dan **11,79 s pada FULL-2**; `observedAcknowledgedOrderLoss = 0`), plus pemecahan RTO per fase (`Infra`, `DB+WAL`, `Service Up`, `First Biz Op`). Keterkaitan dengan **Proposed SLA 99,9% bulanan (43,2 menit/30 hari)** di `02_P1_Disaster_Recovery_Plan.docx` memperlihatkan margin keamanan yang kuat walau `DR-S07` (`117s FAIL`) membuktikan WAL tidak boleh dimatikan.

Selain matriks inti di atas, pengujian komponen P4 (`DR-C01..DR-C05`) mengonfirmasi bahwa matinya Pgpool `pool-a-j` tidak memicu failover DB palsu, matinya kedua `redis-cache-{{j,s}}` mengalihkan `/api/products` ke header aman **`X-Catalog-Cache: BYPASS`**, restart `global-router` pulih dalam **`2.693 ms`**, serta percobaan ulang transaksi *commit-doubt* tetap menghasilkan **`200 DUPLICATE`** pada nomor struk asli (`1000000000340`).

## 5. Tangkapan Layar Verifikasi Failover & Pemulihan Langsung di Browser

![Gambar 4.5 Pra-Padam: Seluruh Shard PROTECTED streaming|sync Antara Jakarta dan Surabaya](../evidence/dr_01_protected_pre_outage.png)

![Gambar 4.6 Saat Insiden Jakarta Padam Total (DEGRADED): Surabaya Mengambil Alih Seluruh Trafik, Sesi & Aset](../evidence/dr_02_jakarta_outage_degraded.png)

![Gambar 4.7 Pasca Failback: pg_rewind Berhasil & Seluruh Shard Kembali Ke Status PROTECTED](../evidence/dr_03_post_recovery_protected.png)
"""
    reports.append(('05_P4_Disaster_Recovery_Test_dan_Restore', {
        'meeting_label': 'Pertemuan 4 — Disaster Recovery Test dan Restore',
        'title': 'Pengujian Empiris Disaster Recovery, Hard Fencing Split-Brain, dan Restore Total Dual-Site',
        'subtitle': 'Eksekusi 15/15 Skenario P1 DRP & 7/7 Uji Ketat V2 (175.1s/183.8s Full Wipe, 0 Lost ACKs, Bound 17.0s/11.8s) vs DR-S07 (117s FAIL)',
        'short_header': 'Pertemuan 4: DR Test & Restore',
        'honest_status': 'C7, C11, R4 & V1-V3 PASS (RTO 37.4s-183.8s <= 300s, 0 Acked Loss Pra-Replay; DR-S07 Tanpa WAL 117s FAIL Preserved)',
    }, r5_md))

    # ==================================================================
    # LAPORAN 6 — PERTEMUAN 5: CONTENT DELIVERY NETWORK (CDN)
    # ==================================================================
    r6_md = f"""# Laporan Pertemuan 5 — Content Delivery Network (CDN)

**Proyek:** TEDUH Elastic Multi-Site Flash Sale E-Commerce (`teduh-multisite`, Revision 2 — `Cand 4a`)  
**Identitas Akademik:** Cloud Computing · Kelompok 1 (Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho) · Prodi Sistem Informasi · UIN Sunan Ampel Surabaya · Semester 5  
**NIM Anggota:** `[NIM Masing-Masing Anggota — Lengkapi Sebelum Penyerahan]`  
**Dosen Pengampu:** Pak Yasin (`[Nama Lengkap & Gelar Dosen]`)  
**Tanggal Kompilasi Teknis:** `26 November 2026` · **Tanggal Pengumpulan Resmi:** `[Tanggal Pengumpulan Resmi]`  

---

## 1. Peran Lapisan CDN & Penempatan dalam Arsitektur Sistem Lengkap

Laporan ini merupakan laporan resmi **Pertemuan 5 — Content Delivery Network (CDN)**. Menjawab evaluasi perkuliahan **Pak Yasin** mengenai cara kerja backend API terhadap layanan CDN, arsitektur TEDUH secara eksplisit **memisahkan metadata katalog JSON dari pengiriman byte biner gambar produk maupun berkas bundel statis**:
- Pada jalur API **`GET /api/products`**, server Express **hanya** merakit JSON ringan berisi harga, sisa hak stok agregat, dan **URL relatif berversi** (`/assets/product-images/*.webp`, `/assets/branding/logo-v1.svg`, `/assets/banners/sale-v1.webp`). Server backend dan PostgreSQL **sama sekali tidak pernah membaca atau mem-proksi byte gambar dari disk pada hot path reguler**.
- Browser klien selanjutnya mengambil URL `/assets/...` tersebut pada **origin HTTP yang sama (`:8080`)**, lalu `global-router` dan **`ingress-{{j,s}}`** membelokkannya menuju lapisan **`edge-{{j,s}}` (Nginx Cache LRU)** yang ditopang dua penyimpanan objek independen **`minio-j` & `minio-s`**.

![Gambar 5.1 Arsitektur Kanonik Master Lengkap TEDUH Revision 2 Memperlihatkan Pemisahan Jalur API vs CDN](../evidence/diagram_01_Arsitektur_Master_Lengkap.png)

## 2. Alur Dual-Origin Object Storage MinIO (`SHA-256`) & Edge Caching Layer

![Gambar 5.2 Arsitektur Dual-Origin MinIO (28 Objek SHA-256), Nginx CDN Edge LRU & Failover Lintas Situs](../evidence/diagram_12_CDN_MinIO_Upload_dan_Delivery.png)

1. **Publikasi Kembar & Manifest Kriptografis:** Layanan manajemen sementara **`asset-admin`** mengunggah seluruh **`{c13['minioAssetCount']['manifest']}` aset statis** (gambar WebP produk, logo SVG, banner, serta bundel JS/CSS bertanda hash 16-hex) secara sinkron ke **`minio-j` (Jakarta)** dan **`minio-s` (Surabaya)**, memverifikasi setiap checksum terhadap **`frontend/asset-manifest.sha256`**, dan menyimpan cadangan snapshot bersih ke Zona Recovery (`.multisite-recovery/<project>/asset-snapshots/`).
2. **Kebijakan Cache Edge Terukur (`infra/multisite/nginx/cdn-edge.conf.template` & `docker-compose.yml`):** Parameter runtime baku disetel ke **`FLASH_CACHE_SIZE=100m`** (`1m` saat uji eviction paksa C6), **`FLASH_CACHE_TTL=5m`**, `inactive=30m`, **`proxy_cache_lock on`** (menyatukan lonjakan dingin paralel ke 1 fetch origin saja), serta **`proxy_cache_use_stale`** saat origin tersendat:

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

## 3. Verifikasi Siklus Cache, Eviction LRU, Failover Origin, & Beban `1,000 VU` (`C6`, `R3`, `Q1`, `Q5`)

![Gambar 5.3 Perbandingan Kinerja Profil 1,000 VU: CDN Static Assets (902 ms p95, 0% Error) vs Jalur API Baca & Tulis](../evidence/chart_3_c10_1000vu_profiles.png)

**Tabel 5.1 — Ringkasan Verifikasi Fungsional & Stres CDN MinIO + Nginx Edge (`C6`, `R3`, `Q1`, `Q5`)**

| Pengujian CDN / MinIO | Skenario Terukur yang Dijalankan | Hasil Faktual Tercatat | Status |
|---|---|---|---|
| **Dual Upload & Audit SHA-256 (`C6 & Q5`)** | `asset-admin upload` & pemeriksaan objek di `minio-j` dan `minio-s` pasca restorasi Q1 | **`{c13['minioAssetCount']['j']}/{c13['minioAssetCount']['manifest']}`** (`minio-j`) & **`{c13['minioAssetCount']['s']}/{c13['minioAssetCount']['manifest']}`** (`minio-s`) cocok `frontend/asset-manifest.sha256` | **PASS** |
| **Siklus Cache `MISS -> HIT -> EXPIRED`** | Penarikan melalui `/_site/jakarta` & `/_site/surabaya` lalu verifikasi hangat akhir Q5 | Transisi nyata header **`X-Cache-Status: MISS -> HIT -> EXPIRED`**; pada Q5 kedua situs melaporkan **`HIT` (`jCacheWarm=HIT`, `sCacheWarm=HIT`)** | **PASS** |
| **LRU Cache Eviction Nyata (`C6`)** | Setel zona edge berkapasitas kecil `1m` dan banjiri aset beragam | Eviction otomatis Nginx LRU memangkas isi cache disk dari **`76` berkas menjadi `36` berkas** tanpa error HTTP | **PASS** |
| **Failover Edge & Origin Lintas Situs (`C6 / DR-C03`)** | Matikan `edge-j`, lalu matikan `minio-j` di tengah permintaan gambar | `ingress-j` membelok ke **`edge-s`**, dan `edge-s` otomatis memakai **`minio-j`/`minio-s`** backup origin (`200 OK`) | **PASS** |
| **Pemulihan Aset Bencana Total (`R4-V2-FULL-1/2`)** | Musnahkan kedua container + volume `minio-j` & `minio-s`, lalu jalankan `asset-admin restore` | Seluruh `28/28` aset pulih dari snapshot zona recovery dalam fase infra `53,3s / 64,5s` (RTO total `{sc_full1['serviceRtoExactSeconds']}s` / `{sc_full2['serviceRtoExactSeconds']}s`), **`200 OK`** | **PASS** |
| **Stres Isolasi CDN `1,000 VU` (`R3`)** | Penarikan terfokus aset statis melalui Nginx CDN Edge pada **`1,000 VU`** | **`{l_cdn['rps']:.2f} req/s`**, `{l_cdn['requests']:,}` reqs selesai, **`p95 = {l_cdn['p95Ms']:.2f} ms <= 1,000 ms`**, **`0.00%` error** | **PASS** |
| **Bebas Hambatan di Beban Campuran `Q1` (`T1–T3`)** | **`200,000` request aset (`T1`)**, **`100,000` request aset (`T2`)**, & **`99,226` (`T3` `10m`)** di beban nyata toko | `T1 asset p95 = {q1_t1['latencyMs']['asset']['p95']} ms`; `T2 asset p95 = {q1_t2['latencyMs']['asset']['p95']} ms`; `T3 asset p95 = {q1_t3_ev['latencyMs']['asset']['p95']} ms`, **`0` error** | **PASS** |

## 4. Kesimpulan & Batasan Arsitektural CDN Lokal

Hasil uji membuktikan bahwa arsitektur CDN + Object Storage TEDUH berhasil melindungi jalur aplikasi backend & PostgreSQL: pada saat beban murni aset dinaikkan hingga **`1,000 VU`** (`{l_cdn['rps']:.2f} req/s`, `p95 = {l_cdn['p95Ms']:.2f} ms`, `0,00%` error) maupun di tengah **1 juta pengunjung kumulatif (`T2`/`T3`)**, edge cache menyajikan konten gambar WebP dalam hitungan sub-detik tanpa membebani CPU maupun I/O tulis database.

> [!NOTE]
> **Batasan Jujur Pertemuan 5:** Dalam topologi simulasi Docker lokal ini terdapat `1` kontainer Edge (`edge-j`, `edge-s`) serta `1` MinIO (`minio-j`, `minio-s`) di atas host SSD yang sama, tanpa jarak geografis ISP maupun DNS Anycast sejati seperti Cloudflare/CloudFront di produksi nyata. Namun pola arsitektural (*cache headers, proxy lock, dual origins, immutable SHA-256 URLs, & decoupling dari Express/PostgreSQL*) mencerminkan standar desain CDN industri sepenuhnya.
"""
    reports.append(('06_P5_Content_Delivery_Network', {
        'meeting_label': 'Pertemuan 5 — Content Delivery Network (CDN)',
        'title': 'Content Delivery Network (CDN), Dual-Origin MinIO SHA-256, dan Penyampaian Aset Statis',
        'subtitle': 'Pemisahan Metadata API vs Biner Aset, Nginx LRU Cache (MISS/HIT/EXPIRED), Failover Cross-Site, & Uji Stres 1,000 VU (1,349 req/s)',
        'short_header': 'Pertemuan 5: Content Delivery Network',
        'honest_status': 'C6, R3 CDN 1,000-VU, Q1 Asset Loads, & Q5 Warm HIT Verification PASS (28/28 SHA-256, 0.00% Error, p95 902.05 ms)',
    }, r6_md))

    # Build exact 6 MD and 6 DOCX files
    for stem, meta, md_body in reports:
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

**Kelompok 1 · Program Studi Sistem Informasi · UIN Sunan Ampel Surabaya · Semester 5**  
**Mata Kuliah:** Cloud Computing · **Dosen Pengampu:** Pak Yasin (`[Nama Lengkap & Gelar Dosen]`)  
**Tim Penyusun:** Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho *(isi NIM masing-masing pada halaman sampul sebelum penyerahan)*  
**Arsitektur Kanonik:** Revision 2 — Elastic Multi-Site Sharding (`Cand 4a`, Default `N=3` Shards, `31` Kontainer, `5,632 MiB` / `5.50 GiB`)  
**Struktur Akademik:** **5 Pertemuan / 6 Laporan Utama** (`01_P1_Spesifikasi_Arsitektur_Sistem`, `02_P1_Disaster_Recovery_Plan`, `03_P2_Containerization`, `04_P3_Stress_Testing_dan_Autoscaling`, `05_P4_Disaster_Recovery_Test_dan_Restore`, `06_P5_Content_Delivery_Network`) — **bebas laporan P6**.  

---

## Struktur Direktori Paket Final (`final-submission/`)

| Subdirektori / Berkas | Isi Utama | Keterangan |
|---|---|---|
| `reports/` | `01_P1_Spesifikasi_Arsitektur_Sistem.docx` s/d `06_P5_Content_Delivery_Network.docx` | Tepat **6 laporan akademik resmi (.docx)**; masing-masing memuat **`diagram_01_Arsitektur_Master_Lengkap.png`** (`6/6`), sampul formal, header berulang tabel, dan nomor halaman dinamis. |
| `report-sources/` | `01_P1_Spesifikasi_Arsitektur_Sistem.md` s/d `06_P5_Content_Delivery_Network.md` | Tepat **6 sumber Markdown (.md)** bersesuaian 1:1 dengan seluruh tautan relatif `../evidence/*.png` terverifikasi aktif. |
| `diagrams/` | `TEDUH_MULTI_SITE.drawio` + `12` PNG `diagram_01..diagram_12.png` | Berkas master diagram Draw.io `12` halaman editable & seluruh hasil ekspor PNG resolusi tinggi. |
| `evidence/` | `12` diagram, `11` grafik (`chart_1..chart_11`), `5` UI PNG, `3` live DR PNG, & ringkasan JSON (`q1-summary.json`, `f1`, `f2`, `r1–r4`, `c11`, `c13`) | Artefak empiris bebas rahasia/kredensial. |
| `supporting-documents/` | `FINAL_DEMO_RUNBOOK.md`, `FINAL_ORAL_DEFENSE_GUIDE.md`, `FINAL_EVIDENCE_INDEX.md`, `FINAL_REPORT_CONSISTENCY_MATRIX.md`, `FINAL_CORRECTION_LEDGER.md`, `FINAL_CHECKPOINT_MATRIX.md`, spesifikasi `01`–`10` | Dokumentasi teknis pendukung & ketertelusuran audit. |
| `MANIFEST.sha256` | Daftar checksum SHA-256 seluruh berkas dalam paket | Validasi integritas portabel. |
"""
    (FINAL_SUB / 'README.md').write_text(readme_sub, encoding='utf-8')
    print('GENERATED_6_REPORTS_AND_SUPPORTING_DOCS')


if __name__ == '__main__':
    main()

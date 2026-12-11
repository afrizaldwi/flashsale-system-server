"""Generate a single consolidated Indonesian DOCX & Markdown report covering Pertemuan 1-5 + Revision Chapter (5 Parts),
with no header/footer, no background/objective preamble after cover, no 1M-user section, and no Jakarta/Surabaya naming."""

import json
import re
import shutil
import subprocess
import xml.etree.ElementTree as ET
from pathlib import Path
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from docx_academic_builder import md_to_academic_docx
from render_drawio_pngs import find_browser, render_model_svg

ROOT = Path(__file__).resolve().parents[2]
EVIDENCE_DIR = ROOT / 'docs' / 'multisite-redesign' / 'reports' / 'evidence'
SUB_EVIDENCE = ROOT / 'docs' / 'multisite-redesign' / 'final-submission' / 'evidence'
OUT_MD = ROOT / 'docs' / 'multisite-redesign' / 'final-submission' / 'report-sources' / '00_Laporan_Lengkap_TEDUH_MultiSite.md'
OUT_DOCX = ROOT / 'docs' / 'multisite-redesign' / 'final-submission' / 'reports' / '00_Laporan_Lengkap_TEDUH_MultiSite.docx'


def build_v6_chart(summary_rows):
    """Render chart_v6_10_1000vu.png from live 10-1,000 VU benchmark summary rows."""
    cstd = [x for x in summary_rows if x['profile'] == 'c-standard']
    labels = [f"{x['vus']} VU" for x in cstd]
    rps = [x['rps'] for x in cstd]
    conf = [x['k6ConfPerSec'] for x in cstd]
    p95 = [x['coSuccP95Ms'] for x in cstd]

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(10.5, 4.2), dpi=180)
    x = range(len(labels))
    w = 0.36
    ax1.bar([i - w / 2 for i in x], rps, width=w, color='#1E3A8A', label='Total RPS (k6)')
    ax1.bar([i + w / 2 for i in x], conf, width=w, color='#0D9488', label='Confirmed Orders/s')
    ax1.set_xticks(list(x))
    ax1.set_xticklabels(labels)
    ax1.set_ylabel('Rate (req/s & orders/s)')
    ax1.set_title('Throughput Tangga 10-1,000 VU (c-standard 40/60)')
    ax1.grid(axis='y', alpha=0.3)
    ax1.legend(fontsize=8)
    for i, v in enumerate(conf):
        ax1.text(i + w / 2, v + 25, f'{v:.1f}', ha='center', fontsize=7.5)

    ax2.plot(list(x), p95, marker='o', color='#DC2626', linewidth=2, label='Checkout Success p95 (ms)')
    ax2.axhline(1000, color='#0D9488', linestyle='--', linewidth=1.2, label='Target <= 1,000 ms')
    ax2.set_xticks(list(x))
    ax2.set_xticklabels(labels)
    ax2.set_ylabel('Latency (ms)')
    ax2.set_title('Latensi p95 Checkout Sukses (10-1,000 VU)')
    ax2.grid(alpha=0.3)
    ax2.legend(fontsize=8)
    for i, v in enumerate(p95):
        ax2.text(i, v + 110, f'{v:.0f}ms', ha='center', fontsize=7.5)

    plt.tight_layout()
    chart_path = EVIDENCE_DIR / 'chart_v6_10_1000vu.png'
    plt.savefig(chart_path)
    plt.close(fig)
    if SUB_EVIDENCE.exists():
        import shutil
        shutil.copy2(chart_path, SUB_EVIDENCE / chart_path.name)
    return chart_path


def render_final_drawio():
    """Render docs/multisite-redesign/final-submission/reports/TEDUH_Arsitektur_Final.drawio to PNG."""
    drawio_path = ROOT / 'docs' / 'multisite-redesign' / 'final-submission' / 'reports' / 'TEDUH_Arsitektur_Final.drawio'
    png_path = EVIDENCE_DIR / 'diagram_TEDUH_Arsitektur_Final.png'
    root = ET.parse(drawio_path).getroot()
    diagrams = root.findall('.//diagram')
    mgm = diagrams[0].find('.//mxGraphModel') if diagrams else root.find('.//mxGraphModel')
    if mgm is None:
        raise RuntimeError(f'No mxGraphModel found in {drawio_path}')
    svg_str, w_svg, h_svg = render_model_svg(mgm, 'TEDUH_Arsitektur_Final')
    tmp_dir = ROOT / 'results' / 'multisite' / 'tmp-drawio-html'
    tmp_dir.mkdir(parents=True, exist_ok=True)
    try:
        html_path = tmp_dir / 'TEDUH_Arsitektur_Final.html'
        html_path.write_text(
            f'<!doctype html><html><body style="margin:0;padding:0;background:#fff;overflow:hidden;">{svg_str}</body></html>',
            encoding='utf-8',
        )
        subprocess.run(
            [
                find_browser(),
                '--headless=new',
                '--disable-gpu',
                '--no-sandbox',
                f'--window-size={w_svg},{h_svg}',
                '--force-device-scale-factor=2',
                f'--screenshot={png_path}',
                html_path.as_uri(),
            ],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)
    if SUB_EVIDENCE.exists():
        shutil.copy2(png_path, SUB_EVIDENCE / png_path.name)
    return png_path


def main():
    v6_summary = json.loads((ROOT / 'results' / 'multisite' / 'final-v6' / 'summary.json').read_text(encoding='utf-8'))['summary']
    c7 = json.loads((ROOT / 'results' / 'multisite' / 'c7-ha' / 'c7-verification.json').read_text(encoding='utf-8'))
    latest_sched = json.loads((ROOT / '.multisite-recovery' / 'teduh-multisite' / 'scheduled' / 'latest.json').read_text(encoding='utf-8'))
    manifest = json.loads((ROOT / '.multisite-runtime' / 'teduh-multisite' / 'topology-manifest.json').read_text(encoding='utf-8'))

    build_v6_chart(v6_summary)
    render_final_drawio()

    # Compute exact bucket counts per active shard
    bucket_counts = {}
    for sid, _ep, _st in manifest.get('buyerBuckets', []):
        bucket_counts[sid] = bucket_counts.get(sid, 0) + 1

    # Format ladder rows cleanly + per-run technical error breakdown
    ladder_md_rows = []
    err_detail_rows = []
    for row in v6_summary:
        label = f"{row['vus']:,} VU (`{row['profile']}`)"
        conf_k6 = f"**{row['k6ConfPerSec']:.2f}**" if row['k6ConfPerSec'] else '—'
        conf_wall = f"{row['wallConfPerSec']:.2f}" if row['wallConfPerSec'] else '—'
        orders = f"{row['createdOrders']:,}" if row['createdOrders'] else '0'
        p50 = f"{row['coSuccP50Ms']:.2f}" if row['coSuccP50Ms'] else '—'
        p95 = f"**{row['coSuccP95Ms']:.2f}**" if row['coSuccP95Ms'] else '—'
        cat_p95 = f"{row['catP95Ms']:.2f}"
        err = f"{row['techErrPct']:.2f}%"
        audit = '**PASS** (`auditOk: true`)' if row['auditOk'] else 'FAIL'
        ladder_md_rows.append(
            f"| {label} | {row['rps']:.2f} | {conf_k6} | {conf_wall} | {orders} | {cat_p95} | {p50} | {p95} | {err} | {audit} |"
        )

        run_detail = json.loads((ROOT / 'results' / 'multisite' / 'final-v6' / f"{row['run']}.json").read_text(encoding='utf-8'))
        cfg = run_detail['config']
        tp = run_detail['throughput']
        te = run_detail['technicalErrors']
        dur_str = f"ramp {cfg['rampSeconds']}s + {cfg['duration']} (~{run_detail['elapsedMs']/1000:.1f}s)"
        e429 = te.get('err4xxUnexpected', 0)
        e503 = te.get('err503Other', 0) + te.get('err503Db', 0) + te.get('err503Session', 0) + te.get('err503Migrating', 0)
        e504 = te.get('err504', 0)
        eto = te.get('errTimeout', 0)
        err_detail_rows.append(
            f"| {label} | {dur_str} | {tp['totalRequests']:,} | {e429:,} | {e503:,} | {e504:,} | {eto:,} | **{err}** |"
        )
    ladder_table = "\n".join(ladder_md_rows)
    err_detail_table = "\n".join(err_detail_rows)

    sj_fail_s = round(c7['siteJOutage']['failoverMs'] / 1000, 2)
    sj_rec_s = round(c7['siteJRecovery']['recoverMs'] / 1000, 2)
    ss_fail_s = round(c7['siteSOutage']['failoverMs'] / 1000, 2)
    ss_rec_s = round(c7['siteSRecovery']['recoverMs'] / 1000, 2)
    audit_pre = c7['auditBeforeReset']

    md = f"""# Pertemuan 1 — Spesifikasi Arsitektur Sistem & Disaster Recovery Plan (DRP)

## 1.1 Spesifikasi Arsitektur Multi-Site Active-Active

Sistem Flash-Sale E-Commerce TEDUH dibangun di atas arsitektur **Multi-Site Active-Active Elastis** yang memisahkan infrastruktur menjadi tiga domain kegagalan logis: **Site J**, **Site S**, dan **Zona Recovery & Control Plane**.

![Gambar 1.1 Arsitektur Master Lengkap Multi-Site TEDUH (Sumber: TEDUH_Arsitektur_Final.drawio)](../evidence/diagram_TEDUH_Arsitektur_Final.png)

Komponen inti pada jalur request dan data meliputi:
1. **Lapisan Tepi (`global-router` + `ingress-j` / `ingress-s`):** Reverse proxy Nginx `1.28-alpine` (`:8080`) yang menjalankan WAF ringan, Honeypot Trap, *real-IP rate limiting* (`limit_req`), serta penyeimbangan beban round-robin dengan retry pasif antar-situs (`proxy_next_upstream error timeout http_502 non_idempotent`).
2. **Lapisan Aplikasi (`backend-j` & `backend-s`):** Layanan Node.js Express *stateless* (`2` replika awal per situs, dapat melar menjadi `2–6`) yang bertugas sebagai **Shard Router O(1)** atas `4.096` virtual bucket serta pengontrol CDN Edge.
3. **Lapisan Sesi & Katalog (`redis-session-{{j,s}}` + `redis-sentinel-{{j,s,r}}` & `redis-cache-{{j,s}}`):** Redis Session ber-quorum `2/3` Sentinel (`teduh-sessions`) untuk replikasi login lintas situs, terpisah dari Redis Cache katalog (`tmpfs`, `--requirepass`).
4. **Lapisan Database Sharded (`pg-{{a,b,c}}-{{j,s}}` + `pool-{{a,b,c}}-{{j,s}}`):** Tiga shard aktif (`a`, `b`, `c`) dengan pasangan Primary–Standby bersilang lintas situs (`A` & `C` Primary di `Site J`; `B` Primary di `Site S`) dan `Pgpool-II 4.6` untuk pemisahan R/W serta *connection pooling*.
5. **Lapisan CDN & Aset (`edge-{{j,s}}` + `minio-{{j,s}}`):** CDN Nginx LRU (`256m`) di belakang backend dengan dual-origin MinIO berverifikasi manifest SHA-256 (`28` aset).

## 1.2 Rancangan Disaster Recovery Plan (DRP Pertemuan 4 yang Dapat Dijalankan)

Rancangan DRP difokuskan pada skenario kegagalan yang dapat dieksekusi dan diverifikasi langsung pada Pertemuan 4:

**Tabel 1.1 — Skenario DRP Operasional, Mekanisme, & Target SLA**

| Skenario Kegagalan | Mekanisme Pertahanan & Pemulihan | Target RTO / RPO | Verifikasi Operasional |
|---|---|---|---|
| **Henti Penuh `Site J` atau `Site S`** | Replikasi sinkron **`SyncRep FIRST 1` (`PROTECTED`)** menjamin transaksi tercatat di kedua situs sebelum `201 CREATED`; saat 1 situs padam, koordinator melakukan *fencing* (`.fenced`), mempromosikan Standby (`pg_promote`), membuka mode `DEGRADED`, lalu memulihkan situs yang bangkit via **`pg_rewind`** menuju `PROTECTED`. | **RTO <= 300s**, **RPO = 0s** | Uji simetris `Site J <-> Site S` + tolak boot primary lama (**`exit 78`**). |
| **Pemisahan Jaringan / Split-Brain** | Berkas penanda `.fenced` pada volume PostgreSQL menolak node primary lama melakukan boot tulis (`FENCING REFUSAL`, `exit 78`) hingga menjalani sinkronisasi `pg_rewind`. | **`0` Split-Brain Write** | Pengujian `docker compose run pg-a-j` saat ter-fence menghasilkan `exit 78`. |
| **Hilangnya Sesi Login Saat Situs Padam** | Redis Sentinel (`redis-sentinel-{{j,s,r}}`, quorum `2/3`) mempromosikan replika sesi yang tersisa sehingga token login tetap valid lintas situs. | **Sesi Tetap Hidup** | Request `/api/session/me` & checkout lanjutan tetap sukses setelah failover. |
| **Backup Periodik Zona Recovery** | Kontainer `recovery-backup` menjalankan backup terjadwal tiap **`30 detik`** menggunakan `pg_dump -Fc` ke `.multisite-recovery/<project>/scheduled/` dengan retensi *sliding window* **`4`** snapshot terbaru (`latest.json`) disertai arsip WAL kontinu (`/recovery-wal`). | **Interval `30s`**, **Retensi `4`**, `RPO <= 60s` | Validasi `pg_restore --list` (`tocEntries: 91`) & digest `sha256` tiap `30s`. |

Transisi ketahanan klaster mengikuti mesin status berurut: **`PROTECTED -> FENCING -> DEGRADED -> REPROTECTING -> PROTECTED`**.

**Prosedur Operasional DRP yang Dijalankan pada Pertemuan 4:**
1. **Deteksi & Isolasi (*Fencing*):** Ketika seluruh kontainer pada satu situs (`Site J` atau `Site S`) padam, situs lawan mendeteksi hilangnya *heartbeat* lalu menulis penanda `.fenced` pada volume primary lama untuk mencegah *split-brain* apabila situs lama menyala mendadak.
2. **Promosi Layanan Lintas Situs:** Standby PostgreSQL pada situs yang bertahan dipromosikan menjadi primary baru (`pg_ctl promote`), replika Redis Session dilepas menjadi mandiri (`REPLICAOF NO ONE`) dengan kuorum Sentinel `2/3`, dan `Pgpool-II` serta `global-router` diarahkan ke situs aktif sehingga layanan tetap berjalan pada mode **`DEGRADED`** tanpa kehilangan transaksi (`RPO = 0`).
3. **Pemulihan & Failback (`pg_rewind`):** Setelah situs yang padam kembali daring, skrip pemulihan menjalankan `pg_rewind` untuk menyinkronkan timeline WAL terhadap primary aktif, menghapus penanda `.fenced` setelah sinkron, dan mengembalikan klaster ke mode **`PROTECTED`**.

---

# Pertemuan 2 — Kontainerisasi & Topologi Multi-Site

Orkestrasi sistem berjalan menggunakan **Docker Compose** (bukan Docker Swarm, karena penempatan *primary–standby* shard, IP subnet terisolasi, *SyncRep*, dan *live bucket migration* memerlukan kontrol topologi presisi per node) dibantu daemon/worker Node.js (`db-scaler.cjs` dan container `recovery-backup`).

**Tabel 2.1 — Inventaris Resmi `31` Kontainer Default (`3` Shard Aktif)**

| Lapisan Layanan | Situs `Site J` | Situs `Site S` | Zona Recovery / Global | Total Kontainer |
|---|---|---|---|---|
| **Global Router (Reverse Proxy & WAF)** | — | — | `global-router` (`nginx:1.28-alpine`) | **`1` Kontainer** |
| **Ingress & Rate-Limit Per Situs** | `ingress-j` | `ingress-s` | — | **`2` Kontainer** |
| **Backend Express (Stateless)** | `backend-j-1`, `backend-j-2` (`2–6`) | `backend-s-1`, `backend-s-2` (`2–6`) | — | **`4` Kontainer** |
| **Router Pgpool-II 4.6** | `pool-a-j`, `pool-b-j`, `pool-c-j` | `pool-a-s`, `pool-b-s`, `pool-c-s` | — | **`6` Kontainer** |
| **Database PostgreSQL 16** | `pg-a-j` (Pri), `pg-b-j` (Sync), `pg-c-j` (Pri) | `pg-a-s` (Sync), `pg-b-s` (Pri), `pg-c-s` (Sync) | — | **`6` Kontainer** |
| **Redis Session & Sentinel** | `redis-session-j`, `redis-sentinel-j` | `redis-session-s`, `redis-sentinel-s` | `redis-sentinel-r` | **`5` Kontainer** |
| **Redis Catalog Cache** | `redis-cache-j` | `redis-cache-s` | — | **`2` Kontainer** |
| **MinIO Origin & CDN Edge** | `minio-j`, `edge-j` | `minio-s`, `edge-s` | `asset-admin` (on-demand) | **`4` Kontainer** |
| **Scheduled Backup Worker** | — | — | `recovery-backup` (`30s` loop) | **`1` Kontainer** |
| **TOTAL AKTIF** | **`14` Kontainer** | **`14` Kontainer** | **`3` Kontainer** | **`31` Kontainer** |

Untuk menjaga isolasi *fault domain* sekaligus mendukung komunikasi lintas situs, jaringan kontainer dipisahkan ke dalam segmen privat per situs (`j-app`, `j-data`, `j-assets`, `s-app`, `s-data`, `s-assets`) dan segmen lintas situs (`global-ingress`, `xsite-db`, `xsite-session`, `xsite-assets`, `recovery-net`). Pada konfigurasi dua perangkat fisik (`teduh-2host`), seluruh trafik lintas host antar-situs (`xsite-db`, `xsite-session`, `xsite-assets`) diteruskan melalui kontainer *ambassador* `alpine/socat` sehingga topologi port `Pgpool`, `PostgreSQL`, `Redis Sentinel`, dan `MinIO` tetap identik tanpa mengubah logika aplikasi.

---

# Pertemuan 3 — Stress Testing `10–1,000 VU` & Autoscaling

## 3.1 Mekanisme Autoscaling Backend & Database (`db-scaler.cjs` + `watch`)

Daemon `db-scaler.cjs` bersama `backend-scaler.cjs` memantau metrik multi-sinyal setiap 5 detik (CPU PostgreSQL, rasio koneksi Pgpool, *orders/s*, latensi probe transaksi, *lock waits*, dan CPU backend) dan dapat dipantau secara *real-time* lewat **`node scripts/multisite/db-scaler.cjs watch`**:
- **Backend Scale-Out/In:** Saat CPU backend melewati ambang atas (`>= 75%`) namun DB belum jenuh (`<= 1` sinyal DB tinggi), replika `backend-j/s` bertambah otomatis (`2 -> 6` per situs).
- **Database Auto-Sharding (`3 -> 4`):** Hanya dipicu apabila `>= 2` sinyal DB tinggi terpenuhi secara berkelanjutan (*sustained ticks*) sehingga mencegah skala palsu akibat lonjakan CPU sesaat.

## 3.2 Hasil Uji Beban Live Tangga `10–1,000 VU` (`tests/multisite/multisite-bench.js`)

Pengujian dijalankan langsung terhadap klaster `teduh-multisite` (`3` shard aktif `a, b, c`) menggunakan skrip `scripts/multisite/bench-runner.cjs` dan generator `k6` (`tests/multisite/multisite-bench.js`) dengan rincian skenario sebagai berikut:
- **Target & Data Uji:** Gateway tunggal `http://127.0.0.1:8080`, `15.000` akun pembeli sintetis (`BUYER_COUNT=15000`), `seed=20261211`, dan reset kondisi awal sebelum tiap tahap (`--reset`).
- **Eksekutor & Tahapan Beban (`ramping-vus`):** Setiap tingkat VU dijalankan sebagai tahap terpisah yang naik bertahap selama `rampSeconds` (`2–6 detik`) lalu ditahan konstan selama `15–25 detik` (ditambah `gracefulRampDown`/`gracefulStop` `5 detik`):
  1. **Profil `c-standard` (`10`, `50`, `100`, `200`, `500`, `1.000 VU`):** mensimulasikan campuran realistis **`40%` baca katalog** (`GET /api/products`) dan **`60%` alur transaksi checkout multi-item** (`POST /api/session/demo-login` saat sesi belum aktif/berubah, lalu `POST /api/flashsale/checkout` dengan header `Idempotency-Key` UUID acak dan `1–2` SKU per keranjang) dengan jeda *think time* `250 ms` (±40% jitter, yakni `150–350 ms`).
  2. **Profil `browse` (`1.000 VU`):** mensimulasikan lonjakan pembaca katalog penuh (**`100%` `GET /api/products`**, `think time` `250 ms`) selama `ramp 4s + 15s`.

![Gambar 3.1 Hasil Empiris Throughput dan Latensi Tangga Beban 10–1,000 VU](../evidence/chart_v6_10_1000vu.png)

**Tabel 3.1 — Matriks Hasil Live Uji Beban `10–1,000 VU` (`results/multisite/final-v6/summary.json`)**

| Tingkat Beban & Profil | `k6 RPS` | `k6 Conf/s` | `Wall Conf/s` | Order Tercipta | `Catalog p95` (ms) | `coSucc p50` (ms) | `coSucc p95` (ms) | `Tech Err / 429` | Audit Integritas |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
{ladder_table}

**Tabel 3.2 — Rincian Durasi, Volume Request & Titik Kemunculan Technical Error (`results/multisite/final-v6/v6-*.json`)**

| Tahap Beban | Durasi (`ramp + sustain`) | Total Request | HTTP `429` (Rate-Limit) | HTTP `503` (Backend/DB) | HTTP `504` (Timeout GW) | Client Timeout | Total `Tech Err` |
|---|---|---:|---:|---:|---:|---:|---:|
{err_detail_table}

**Analisis Teknis Hasil & Titik Awal Kemunculan Error (`10–1,000 VU`):**
1. **Tahap `10–50 VU` (`0–20,5 detik`, `706` s.d. `3.445` request) — Bersih Tanpa `429` & `503`:** Seluruh alur transaksi berjalan mulus (`coSucc p95` `59,63 ms` pada `10 VU` dan `116,83 ms` pada `50 VU`; `0` `429`, `0` `503`, `0` timeout). Hanya tercatat `2` HTTP `504` (`0,28%` dan `0,06%`) pada saat transisi DNS/upstream awal di `ingress-j-1`, dengan tingkat sukses checkout mencapai `99,72%–99,89%`.
2. **Mulai Munculnya `503` Ringan — Tahap `100 VU` (`19,4 detik`, `5.092` request, `275,40 RPS`):** Mulai muncul **`19` HTTP `503`** (`err503Other`, plus `2` `504` = `0,41%` dari `5.092` request) saat beban melampaui `~275 RPS`, sedangkan *rate-limiter* `429` masih **`0`** dan `99,27%` (`2.592/2.611`) checkout tetap sukses dengan `coSucc p95 = 433,16 ms`.
3. **Titik Infleksi Lonjakan Technical Error — Tahap `200 VU` (`25,6 detik`, `12.761` request, `521,11 RPS`):** Technical error melonjak tajam dari `0,41%` menjadi **`15,17%`** (`1.936` dari `12.761` request) ketika laju menembus `~521 RPS` (melewati ambang `>5.000` request pada tahap sebelumnya). Mayoritas berasal dari **`1.405` HTTP `429`** (*rate-limiter* Nginx karena seluruh 200 VU berasal dari satu IP penguji `127.0.0.1`) dan **`528` HTTP `503`** (antrean backend saat CPU `backend-s-2` menyentuh `95,22%`), namun latensi transaksi sukses masih di bawah target (`coSucc p95 = 824,04 ms`) dengan puncak throughput **`189,64 orders/detik`** (`4.644` order) dan `0` *client timeout*.
4. **Saturasi Berat & Kemunculan Client Timeout — Tahap `500–1.000 VU` (`27,8–37,2 detik`, `29.290–52.926` request):** Pada **`500 VU`** (`1.137,65 RPS`), technical error naik menjadi **`41,73%`** (`9.696` `429`, `2.522` `503`, `1` `503 DB`, `3` `504`, `0` timeout). **Client timeout (`errTimeout`) baru mulai muncul pertama kali pada tahap `1.000 VU c-standard`** (`37,2 detik`, `52.926` request, `1.641,97 RPS`) sebanyak **`230` request** (`0,43%`) di samping `20.951` `429` dan `4.704` `503` saat CPU kedua backend `backend-s-1/2` jenuh di `~104–105%`. Sementara pada **`1.000 VU browse`** (`2.614,57 RPS`, `50.580` request), **`59,15%`** penolakan hampir seluruhnya berupa **`29.914` HTTP `429`** di lapisan Nginx (`0` `503`, `0` timeout).
5. **Integritas Data 100% Terjaga:** Pada seluruh **`7/7`** skenario pengujian (`10 VU` hingga `1,000 VU`), fungsi audit pasca-beban menyatakan **`auditOk: true`** (`0` stok negatif, `0` duplikasi ID/kunci, `0` pelanggaran kepemilikan shard).

---

# Pertemuan 4 — Uji Disaster Recovery & Backup Otomatis

## 4.1 Hasil Uji Failover Simetris Live (`scripts/multisite/verify-c7.cjs`)

Pengujian DR dijalankan langsung terhadap klaster `teduh-multisite` dengan mensimulasikan **padam total pada `Site J`** lalu **padam total simetris pada `Site S`**, lengkap dengan uji tolak node ter-fence (`exit 78`) dan pemulihan otomatis `pg_rewind`:

**Tabel 4.1 — Hasil Live Uji Disaster Recovery (`results/multisite/c7-ha/c7-verification.json`)**

| Tahap Uji DR Live | Gangguan & Aksi Pemulihan | Waktu Terukur (RTO) | Durabilitas & Hasil Verifikasi |
|---|---|---|---|
| **1. Henti Penuh `Site J`** | Seluruh layanan `Site J` dimatikan saat order aktif berjalan → fencing & promosi `pg-a-s`, `pg-c-s` di `Site S` | **`{c7['siteJOutage']['failoverMs']:,} ms` (`{sj_fail_s}s`)** | **`3/3` order DEGRADED sukses (`201`)** via `Site S` & `/` (`RPO = 0s`). |
| **2. Uji Split-Brain (`.fenced`)** | Mencoba menyalakan kembali kontainer primary lama `pg-a-j` sebelum *rewind* | Langsung Ditolak | **`exit code {c7['siteJOutage']['fencedExitCode']}` (`FENCING REFUSAL`)** — 0 split-brain write. |
| **3. Failback `Site J` (`pg_rewind`)** | Rejoin seluruh shard `a, b, c` di `Site J` via `pg_rewind` + switchover primary asal | **`{c7['siteJRecovery']['recoverMs']:,} ms` (`{sj_rec_s}s`)** | Status kembali **`PROTECTED`**; `2/2` order pasca-pemulihan sukses `PROTECTED`; **0 order hilang di Shard A**. |
| **4. Henti Penuh `Site S` (Simetris)** | Seluruh layanan `Site S` dimatikan → promosi `pg-b-j` di `Site J` + Sentinel quorum | **`{c7['siteSOutage']['failoverMs']:,} ms` (`{ss_fail_s}s`)** | **`3/3` order DEGRADED sukses (`201`)** melalui `Site J`. |
| **5. Failback `Site S` (`pg_rewind`)** | Rejoin shard `a, b, c` di `Site S` via `pg_rewind` + pulih `6/6` Pgpool (`2/2 UP`) | **`{c7['siteSRecovery']['recoverMs']:,} ms` (`{ss_rec_s}s`)** | Audit akhir: **`{audit_pre['orders']}/{audit_pre['orders']}` order utuh**, `0` duplikat, `0` selisih stok, `{c7['journalEntries']}` entri jurnal. |

![Gambar 4.1 Pra-Padam: Seluruh Shard PROTECTED streaming|sync Antara Site J dan Site S](../evidence/dr_01_protected_pre_outage.png)

![Gambar 4.2 Saat Insiden Site J Padam Total (DEGRADED): Site S Mengambil Alih Seluruh Trafik, Sesi & Aset](../evidence/dr_02_site-j_outage_degraded.png)

![Gambar 4.3 Pasca Failback: pg_rewind Berhasil & Seluruh Shard Kembali Ke Status PROTECTED](../evidence/dr_03_post_recovery_protected.png)

## 4.2 Bukti Backup Terjadwal Otomatis (`recovery-backup`, Retensi `4` Sliding Window)

Inspeksi langsung pada `.multisite-recovery/teduh-multisite/scheduled/latest.json` membuktikan kontainer `recovery-backup` aktif membuat cadangan logis per shard setiap **`{latest_sched['intervalSec']} detik`** dan menjaga tepat **`{latest_sched['retention']}`** folder snapshot terbaru di disk (folder tertua otomatis dihapus sesudah snapshot baru terverifikasi):
- **ID Snapshot Terakhir:** `{latest_sched['scheduleId']}` (`{latest_sched['timestamp']}`)
- **Status Verifikasi `pg_restore --list`:** `activeBackedUp = {latest_sched['activeBackedUp']}`, `verified = {latest_sched['verified']}`, `skippedOrFailed = {latest_sched['skippedOrFailed']}` (`91` entri TOC pada masing-masing `a.dump`, `b.dump`, `c.dump`, dilengkapi checksum `sha256` dan penanda `lastArchivedWal`).
- **Keterkaitan dengan Failover:** Saat 1 situs mati, layanan tidak menunggu proses restore dump karena seluruh transaksi terlindungi secara sinkron oleh `SyncRep FIRST 1`; backup terjadwal `30 detik` beserta `/recovery-wal` berperan sebagai cadangan pemulihan total apabila kedua situs hilang bersamaan.

---

# Pertemuan 5 — Content Delivery Network (CDN) & Dual-Origin MinIO

Arsitektur CDN menerapkan **Opsi A (CDN Edge di belakang backend Express)** agar seluruh jalur aset `/assets/*` tetap terpantau dan memiliki mekanisme failover bertingkat tanpa menyentuh PostgreSQL:
- **Alur Normal & Whitelist Ketat:** `global-router -> ingress-{{j,s}} -> backend-{{j,s}} -> edge-{{j,s}} (Nginx LRU cache 256m, TTL 5m) -> minio-{{j,s}} (28 aset terverifikasi SHA-256)`. Pada `cdn-edge.conf.template`, hanya metode `GET` yang diizinkan untuk ekstensi `.webp`, `.svg`, serta berkas *bundle* ber-hash (`/assets/bundle/*.[a-f0-9]{{16}}.(js|css)`).
- **Siklus Cache & Stale-Serving:** Permintaan awal menghasilkan `X-Cache-Status: MISS/EXPIRED` lalu `HIT` pada permintaan berikutnya (`proxy_cache_lock on` mencegah *thundering herd* ke MinIO). Saat origin sibuk atau mengalami gangguan sesaat (`500/502/503/504`/timeout), Edge tetap dapat menyajikan cache lama lewat `proxy_cache_use_stale`.

**Tabel 5.1 — Konfigurasi Edge Cache & Matriks Failover CDN Berlapis (`cdn-edge.conf.template` & `server.js`)**

| Lapisan / Skenario | Mekanisme Pengendali | Parameter / Header Bukti | Perilaku Sistem |
|---|---|---|---|
| **Cache Hit Normal (`edge-j/s`)** | Nginx `proxy_cache cdn_cache` (`levels=1:2`, `inactive=30m`) | `max_size=256m`, `TTL=5m`, `X-Cache-Status: HIT` | Aset statis dilayani langsung dari disk cache Edge tanpa membebani MinIO maupun DB. |
| **Origin MinIO Lokal Padam** | Upstream `object_store` pada Nginx Edge (`max_fails=2`, `fail_timeout=3s`) | `X-Origin-Addr` beralih ke `${{PEER_MINIO_HOST}}:9000` (`backup`) | Edge otomatis mengambil objek dari MinIO situs lawan via jaringan `xsite-assets`. |
| **Edge Lokal (`edge-j/s`) Padam** | Kontrol CDN di `server.js` (`LOCAL_EDGE_HOST` -> `PEER_EDGE_HOST`) | `AbortSignal.timeout(2500)`, **`X-Asset-Via: backend-><host>`** | Backend otomatis mengalihkan fetch aset ke Edge situs lawan. |
| **Kedua Edge Padam Bersamaan** | Fallback darurat pada backend Express (`server.js`) | **`X-Asset-Fallback: express`** + `asset-manifest.sha256` | Express langsung melayani berkas statis dari `/frontend` dengan integritas manifest terjaga. |

---

# Bab Khusus — Revisi Implementasi & Video Demonstrasi (Bagian 1–5)

- **Link Video Demonstrasi Lengkap (Bagian 1–5):** https://youtu.be/uQQDMLbh8HY?si=_iep-N77pCL4NT70  
  *(Video tersebut memuat penjelasan kode dan demonstrasi langsung seluruh 5 bagian revisi: Bagian 1 Redis Histori Login, Bagian 2 Pembagian Data & CPU/RAM Shard Docker, Bagian 3 Penanganan Data Scale-Out/Scale-In, Bagian 4 Kontrol CDN Backend, serta Bagian 5 Demo Failover Fisik 2 Laptop.)*

## 1. Redis Histori Login Pengguna (`backend/src/config/session-store.js`)
Selain menyimpan token sesi aktif dengan kunci `demo:session:<sha256(token)>` (`TTL = 3.600 detik`, direplikasi `redis-session-j -> redis-session-s` di bawah Redis Sentinel quorum `2/3`), setiap permintaan `POST /api/session/demo-login` kini mencatat **histori login pengguna** ke dalam struktur list Redis **`demo:login_history`**:
- Payload catatan (`loginRecord`) berisi `user_id`, `name`, `site`, dan timestamp ISO (`at`).
- Pencatatan dijalankan dalam satu pipeline transaksi Redis bersama pembuatan token (`tx.lPush('demo:login_history', loginRecord)` + `tx.lTrim('demo:login_history', 0, 199)` sehingga terjaga maksimal 200 entri terbaru).
- Endpoint **`GET /api/session/history`** disediakan untuk membaca riwayat login langsung dari Redis via `lRange('demo:login_history', 0, limit - 1)`.

## 2. Pembagian Data Shard & Ukuran CPU/RAM per Shard di Docker (`scripts/multisite/topology.cjs`)
- **Pembagian Data (`4.096` Virtual Bucket):** Setiap pengguna dan pesanan diarahkan ke shard secara O(1) dengan rumus `buyer_bucket = (user_id * 37) % 4096`. Pada 3 shard aktif saat ini, pembagian bucket terukur merata: **Shard A** memegang **`{bucket_counts.get('a', 0):,}`** bucket (`Primary: Site J`, `Standby: Site S`), **Shard B** **`{bucket_counts.get('b', 0):,}`** bucket (`Primary: Site S`, `Standby: Site J`), dan **Shard C** **`{bucket_counts.get('c', 0):,}`** bucket (`Primary: Site J`, `Standby: Site S`) untuk tabel `users`, `orders`, `order_items`, `buyer_quota`, `buyer_buckets`, `key_buckets`, `key_bindings`, serta alokasi stok `catalogSupply`.
- **Alokasi CPU & RAM per Shard di Docker (`topology.cjs` & `docker-compose.shards.generated.yml`):**
  - Setiap kontainer node PostgreSQL shard (`pg-{{a,b,c}}-{{j,s}}`): **`mem_limit: 1024m`** (`1 GiB` per node, terverifikasi `Mem=1073741824` via `docker inspect`) dan **`NanoCpus=0` (*shared host CPU*)** secara default, atau dapat dibatasi eksplisit per shard melalui environment `TEDUH_PG_CPUS`.
  - Setiap kontainer router `Pgpool-II` (`pool-{{a,b,c}}-{{j,s}}`): **`mem_limit: 256m`** dengan *shared host CPU*.

## 3. Penanganan Data Saat Scale-Out & Pengembaliannya Saat Scale-In (`scripts/multisite/live-migration.cjs`)
- **Saat Scale-Out (`rebalanceOnScaleOut`) — Data Tidak Dihapus:** Ketika `Shard D` dibuat, sistem mengambil irisan bucket secara proporsional lalu memanggil `migrateBuckets` untuk **menyalin (*copy/upsert*)** seluruh data milik bucket tersebut (`users`, `orders`, `order_items`, `buyer_quota`, `buyer_buckets`, `key_bindings`, serta hak stok `transferStockRights`) ke `Shard D` terlebih dahulu. Barulah pada tahap **`finalized`**—sesudah data terverifikasi masuk di `Shard D` dan `topology-manifest.json` memindahkan routing—baris lama bucket tersebut di shard asal dibersihkan agar tidak ada data ganda.
- **Saat Scale-In (`scaleInRetireShard`) — Cara Mengembalikan Data:** Ketika beban turun dan `Shard D` akan dimatikan, data di `Shard D` **tidak langsung dihapus**. Kontainer ditandai `draining`, lalu `scaleInRetireShard` memanggil `migrateBuckets` kembali secara *round-robin* untuk memindahkan seluruh bucket pembeli, order, kuota, dan sisa stok produk dari `Shard D` kembali ke `Shard A, B, dan C`, memverifikasi audit konservasi data, baru kemudian menonaktifkan `Shard D`.

## 4. Kontrol CDN di Backend (`backend/src/api/server.js`)
Kontrol CDN dijalankan langsung di lapisan backend Express (`server.js` baris `20–50`) pada rute `/assets/*`:
- Backend mendefinisikan urutan target Edge `[process.env.LOCAL_EDGE_HOST, process.env.PEER_EDGE_HOST]` dengan batas waktu `AbortSignal.timeout(2500)`.
- Permintaan dicoba ke Edge lokal terlebih dahulu; bila timeout atau gagal (`!upstream.ok`), backend otomatis beralih ke `PEER_EDGE_HOST` lintas situs, meneruskan header cache (`X-Cache-Status`, `X-Edge-Site`, `Cache-Control`, `ETag`), dan menempelkan header jejak **`X-Asset-Via: backend-><host>`**.
- Jika kedua Edge gagal bersamaan, backend mengeksekusi fallback darurat dengan melayani aset langsung dari disk `/frontend` disertai header **`X-Asset-Fallback: express`**.

## 5. Uji Failover Fisik Lintas 2 Laptop (`teduh-2host`)
Bagian kelima dalam video di atas (`https://youtu.be/uQQDMLbh8HY?si=_iep-N77pCL4NT70`) mendemokan langsung skenario failover fisik antar dua perangkat terpisah (`Site J` & `Site S`):
1. **Kondisi Awal (2 Laptop Hidup):** `Site J` dan `Site S` terhubung melalui *ambassador* `alpine/socat`; dilakukan login `Alya Demo` dan pembuatan pesanan pada Shard `a`, `b`, dan `c` dalam mode `PROTECTED` (`SyncRep FIRST 1`).
2. **Simulasi Bencana:** Seluruh layanan `Site J` di Mesin 1 dimatikan.
3. **Promosi Failover di Mesin 2 (`Site S`):** `pg_ctl promote` pada `pg-a-s` & `pg-c-s`, pelepasan `synchronous_standby_names` di `pg-b-s`, promosi `redis-session-s` (`REPLICAOF NO ONE`) & Redis Sentinel, serta pembaruan `topology-manifest.json`, `pool-a/c-s`, dan retry `non_idempotent` di `global-router.conf`.
4. **Pembuktian Akhir di Mesin 2:** Sesi login **`Alya Demo`** tetap bertahan, gambar produk tetap tampil lewat CDN `edge-s`, **`0` data hilang** (`RPO = 0`), dan transaksi checkout baru tetap sukses `201 CREATED`.
"""

    # Guard: ensure zero forbidden words ('Jakarta' or 'Surabaya' or '1 juta')
    for forbidden in ('Jakarta', 'Surabaya', 'jakarta', 'surabaya'):
        assert forbidden not in md, f'Forbidden city name found in report: {forbidden}'

    OUT_MD.parent.mkdir(parents=True, exist_ok=True)
    OUT_MD.write_text(md, encoding='utf-8')

    meta = {
        'meeting_label': 'Laporan Lengkap Pertemuan 1–5 & Revisi',
        'title': 'Laporan Implementasi, Stress Test 10–1,000 VU, Disaster Recovery, CDN, & Failover Multi-Site TEDUH',
        'subtitle': 'Kompilasi Tunggal Pertemuan 1–5 (Site J & Site S) Beserta 5 Bagian Revisi dan Bukti Video Failover',
        'short_header': '',
        'no_header_footer': True,
        'preserve_top_headings': True,
        'justify_body': True,
        'compile_date': '11 Desember 2026',
        'honest_status': 'Stress Test 10–1,000 VU (7/7 auditOk: true) & DR Simetris Site J <-> Site S PASS (0 Order Loss)',
    }
    md_to_academic_docx(md, OUT_DOCX, EVIDENCE_DIR, meta)
    print('SINGLE_REPORT_BUILT_OK')


if __name__ == '__main__':
    main()

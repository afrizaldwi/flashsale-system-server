import json
import re
from pathlib import Path
from docx import Document
from docx.shared import Inches, Pt, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import nsdecls, qn

ROOT = Path(__file__).resolve().parents[2]
RES = ROOT / 'results' / 'multisite'
REDESIGN = ROOT / 'docs' / 'multisite-redesign'
REPORTS = REDESIGN / 'reports'
EVIDENCE_IMG = REPORTS / 'evidence'
CHECKPOINTS = REDESIGN / 'checkpoint-evidence'

def load_json(rel):
    p = RES / rel
    raw = p.read_bytes()
    if raw.startswith(b'\xff\xfe'):
        txt = raw[2:].decode('utf-16-le')
    else:
        txt = raw.decode('utf-8-sig')
    return json.loads(txt)

# Load authoritative on-disk measurements
c2 = load_json('c2-infra/c2-verification.json')
c3 = load_json('c3-pgpool/c3-verification.json')
c4 = load_json('c4-checkout/c4-verification.json')
c5 = load_json('c5-redis/c5-verification.json')
c6 = load_json('c6-cdn/c6-verification.json')
c7 = load_json('c7-ha/c7-verification.json')
c81 = load_json('c8-1-manifest/c8-1-verification.json')
c82 = load_json('c8-2-policy/c8-2-verification.json')
c83 = load_json('c8-3-scale-out/c8-3-verification.json')
c84 = load_json('c8-4-scale-in/c8-4-verification.json')
c85 = load_json('c8-5-faults/c8-5-verification.json')
c86 = load_json('c8-6-backend/c8-6-verification.json')
c9_cand1 = load_json('c9-cand1/diag-1000vu-std-ramped.json')
c9_cand2 = load_json('c9-cand2/cand2-1000vu-std-ramped.json')
c9_cand3a = load_json('c9-cand3/cand3a-1000vu-std-ramped.json')
c9_cand3b = load_json('c9-cand3/cand3b-1000vu-3x3be-std-ramped.json')
c10 = load_json('c10-bench/c10-summary.json')
c11 = load_json('c11-dr/c11-dr-verification.json')
c11_sched = load_json('c11-dr/c11-scheduled-backup.json')
c12 = load_json('c12-capacity/c12-1m-model.json')

# ------------------ DOCX HELPER ------------------
TEAL_DARK = RGBColor(0x1E, 0x3A, 0x38)
TEAL_MID = RGBColor(0x33, 0x55, 0x53)
INK_BODY = RGBColor(0x1F, 0x29, 0x37)
INK_MUTED = RGBColor(0x4B, 0x55, 0x63)

def set_cell_bg(cell, hex_color):
    shading = parse_xml(f'<w:shd {nsdecls("w")} w:fill="{hex_color}"/>')
    cell._tc.get_or_add_tcPr().append(shading)

def set_table_borders(table):
    tblPr = table._tbl.tblPr
    borders = parse_xml(
        f'<w:tblBorders {nsdecls("w")}>'
        '<w:top w:val="single" w:sz="4" w:space="0" w:color="CBD5E1"/>'
        '<w:bottom w:val="single" w:sz="6" w:space="0" w:color="335553"/>'
        '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="E2E8F0"/>'
        '<w:left w:val="none"/><w:right w:val="none"/><w:insideV w:val="none"/>'
        '</w:tblBorders>'
    )
    tblPr.append(borders)

def add_formatted_runs(p, text, base_size=10.5, base_color=INK_BODY):
    # Handle **bold**, *italic*, and `code` cleanly
    tokens = re.split(r'(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`]+`)', text)
    for tok in tokens:
        if not tok:
            continue
        if tok.startswith('**') and tok.endswith('**'):
            r = p.add_run(tok[2:-2].replace('`', ''))
            r.bold = True
            r.font.size = Pt(base_size)
            r.font.color.rgb = base_color
        elif tok.startswith('*') and tok.endswith('*') and len(tok) > 2:
            r = p.add_run(tok[1:-1].replace('`', ''))
            r.italic = True
            r.font.size = Pt(base_size)
            r.font.color.rgb = base_color
        elif tok.startswith('`') and tok.endswith('`'):
            r = p.add_run(tok[1:-1])
            r.font.name = 'Consolas'
            r.font.size = Pt(max(9.0, base_size - 1.0))
            r.font.color.rgb = TEAL_MID
        else:
            # Strip markdown links [label](url) to label cleanly in docx prose
            clean = re.sub(r'\[([^\]]+)\]\([^)]+\)', r'\1', tok)
            r = p.add_run(clean)
            r.font.size = Pt(base_size)
            r.font.color.rgb = base_color

def md_to_docx(md_text, out_docx_path, img_base_dir):
    doc = Document()
    for sec in doc.sections:
        sec.top_margin = Inches(0.8)
        sec.bottom_margin = Inches(0.8)
        sec.left_margin = Inches(0.85)
        sec.right_margin = Inches(0.85)

    style_normal = doc.styles['Normal']
    style_normal.font.name = 'Calibri'
    style_normal.font.size = Pt(10.5)
    style_normal.font.color.rgb = INK_BODY

    lines = md_text.splitlines()
    i = 0
    in_code = False
    code_buf = []

    while i < len(lines):
        line = lines[i]

        # Code block
        if line.strip().startswith('```'):
            if not in_code:
                in_code = True
                code_buf = []
            else:
                in_code = False
                p = doc.add_paragraph()
                p.paragraph_format.left_indent = Inches(0.2)
                p.paragraph_format.space_before = Pt(4)
                p.paragraph_format.space_after = Pt(6)
                r = p.add_run('\n'.join(code_buf))
                r.font.name = 'Consolas'
                r.font.size = Pt(8.8)
                r.font.color.rgb = RGBColor(0x1E, 0x29, 0x3B)
            i += 1
            continue

        if in_code:
            code_buf.append(line)
            i += 1
            continue

        # Image syntax ![alt](path)
        m_img = re.match(r'^!\[([^\]]*)\]\(([^)]+)\)', line.strip())
        if m_img:
            alt, rel_path = m_img.group(1), m_img.group(2)
            img_path = (img_base_dir / rel_path).resolve()
            if img_path.exists():
                p_img = doc.add_paragraph()
                p_img.alignment = WD_ALIGN_PARAGRAPH.CENTER
                p_img.paragraph_format.space_before = Pt(6)
                p_img.paragraph_format.space_after = Pt(2)
                width_in = Inches(3.2) if 'mobile' in img_path.name else Inches(6.2)
                p_img.add_run().add_picture(str(img_path), width=width_in)
                if alt:
                    p_cap = doc.add_paragraph()
                    p_cap.alignment = WD_ALIGN_PARAGRAPH.CENTER
                    p_cap.paragraph_format.space_after = Pt(8)
                    rc = p_cap.add_run(alt)
                    rc.italic = True
                    rc.font.size = Pt(9.0)
                    rc.font.color.rgb = INK_MUTED
            i += 1
            continue

        # Markdown table
        if line.strip().startswith('|') and i + 1 < len(lines) and re.match(r'^\s*\|[\s:\-\|]+\|\s*$', lines[i + 1]):
            table_lines = []
            while i < len(lines) and lines[i].strip().startswith('|'):
                table_lines.append(lines[i])
                i += 1
            # Parse header + rows (skip separator at idx 1)
            rows_data = []
            for idx_t, tline in enumerate(table_lines):
                if idx_t == 1:
                    continue
                cells = [c.strip() for c in tline.strip().strip('|').split('|')]
                rows_data.append(cells)
            if rows_data:
                ncols = max(len(r) for r in rows_data)
                tbl = doc.add_table(rows=len(rows_data), cols=ncols)
                tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
                set_table_borders(tbl)
                for r_idx, r_vals in enumerate(rows_data):
                    row = tbl.rows[r_idx]
                    for c_idx in range(ncols):
                        val = r_vals[c_idx] if c_idx < len(r_vals) else ''
                        cell = row.cells[c_idx]
                        p = cell.paragraphs[0]
                        p.paragraph_format.space_before = Pt(2.5)
                        p.paragraph_format.space_after = Pt(2.5)
                        if r_idx == 0:
                            set_cell_bg(cell, '234240')
                            r = p.add_run(re.sub(r'[*`]', '', val))
                            r.bold = True
                            r.font.size = Pt(8.8)
                            r.font.color.rgb = RGBColor(0xFF, 0xFF, 0xFF)
                        else:
                            if r_idx % 2 == 0:
                                set_cell_bg(cell, 'F4F7F4')
                            add_formatted_runs(p, val, base_size=8.6, base_color=INK_BODY)
                doc.add_paragraph().paragraph_format.space_after = Pt(2)
            continue

        # Headings
        if line.startswith('# '):
            p = doc.add_paragraph()
            p.paragraph_format.space_before = Pt(6)
            p.paragraph_format.space_after = Pt(6)
            r = p.add_run(re.sub(r'[*`]', '', line[2:].strip()))
            r.bold = True
            r.font.size = Pt(17)
            r.font.color.rgb = TEAL_DARK
        elif line.startswith('## '):
            p = doc.add_paragraph()
            p.paragraph_format.space_before = Pt(12)
            p.paragraph_format.space_after = Pt(4)
            p.paragraph_format.keep_with_next = True
            r = p.add_run(re.sub(r'[*`]', '', line[3:].strip()))
            r.bold = True
            r.font.size = Pt(13.5)
            r.font.color.rgb = TEAL_DARK
        elif line.startswith('### '):
            p = doc.add_paragraph()
            p.paragraph_format.space_before = Pt(8)
            p.paragraph_format.space_after = Pt(3)
            p.paragraph_format.keep_with_next = True
            r = p.add_run(re.sub(r'[*`]', '', line[4:].strip()))
            r.bold = True
            r.font.size = Pt(11.5)
            r.font.color.rgb = TEAL_MID
        elif line.strip() == '---':
            p = doc.add_paragraph()
            p.paragraph_format.space_before = Pt(2)
            p.paragraph_format.space_after = Pt(4)
        elif line.startswith('> '):
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Inches(0.25)
            p.paragraph_format.space_before = Pt(4)
            p.paragraph_format.space_after = Pt(4)
            add_formatted_runs(p, line[2:].strip(), base_size=10.0, base_color=TEAL_MID)
        elif re.match(r'^[-*]\s+', line.strip()) or re.match(r'^\d+\.\s+', line.strip()):
            indent = len(line) - len(line.lstrip())
            p = doc.add_paragraph()
            p.paragraph_format.left_indent = Inches(0.25 + (0.2 if indent >= 2 else 0))
            p.paragraph_format.space_before = Pt(1.5)
            p.paragraph_format.space_after = Pt(2)
            stripped = line.strip()
            add_formatted_runs(p, ('• ' + stripped[2:]) if stripped.startswith(('- ', '* ')) else stripped, base_size=10.0)
        elif line.strip():
            p = doc.add_paragraph()
            p.paragraph_format.space_before = Pt(2)
            p.paragraph_format.space_after = Pt(4)
            add_formatted_runs(p, line.strip(), base_size=10.2)

        i += 1

    doc.save(str(out_docx_path))

def fmt_c10_row_full(r):
    b = r['bizRejects']
    co_p95 = '—' if r['profile'] == 'browse' else f"{r['p95CoMs']:,.2f}"
    co_p99 = '—' if r['profile'] == 'browse' else f"{r['p99CoMs']:,.2f}"
    gate_co = 'N/A' if r['profile'] == 'browse' else ('PASS' if r['gates']['checkoutP95Le1000'] else 'OVER (>1000ms)')
    return (
        f"| `{r['run']}` | {r['vus']} | {r['duration']} | `{r['profile']}` ({r['readPercent']}% R) | {r['supplyMult']}x | "
        f"{r['rps']:,.2f} | {r['created']:,} | {r['confirmedPerSec']:.2f} | {r['replays']} | "
        f"`{b['soldOut']} / {b['localStockUnavailable']} / {b['userLimit']} / {b['conflict409']}` | "
        f"**{r['techErrPct']:.2f}%** | {r['p95CatMs']:.2f} | {co_p95} | {co_p99} | `{gate_co}` | **{'PASS' if r['auditOk'] else 'FAIL'}** |"
    )

def build_c10_rows_table():
    header = [
        '| Run ID | VUs | Dur | Profil | Stok | Total RPS | Confirmed | Conf/s | Replays | Biz 409 (`SO / Loc / UL / Conf`) | Tech Err % | Cat p95 (ms) | Co p95 (ms) | Co p99 (ms) | Gate Co p95 | Audit SQL |',
        '|---|---:|---:|---|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|---|---|',
    ]
    return '\n'.join(header + [fmt_c10_row_full(r) for r in c10['runsSummary']])

# ------------------ 1. UPDATE C10.md ------------------
race = c10['race50vs500']
c10_md = f"""# Checkpoint C10 Evidence — Repeatability Benchmarks, 1,000-VU Matrix, Strict Contention & Honest Saturation Gate

- **Timestamp:** `{c10['timestamp']}`
- **Status:** **`PARTIAL`** (All functional correctness, `<1%` error, catalog latency, & `50 vs 500` race gates PASS; `1,000-VU` checkout `p95` exceeds `1,000 ms` SLA under single-host 3-shard write contention)
- **Commands Run:**
  - `node scripts/multisite/verify-c10-bench.cjs` (10/100/500/1000 ladder, `1000vu-browse`, `200vu` profiles, `500vu-seeded-940`, `50 vs 500` race, CDN check, Chrome E2E)
  - `node scripts/multisite/run-c10-1000vu-matrix.cjs` (paired **`1,000-VU × 60s`** repeated matrix: **`Workload A` `95% read / 5% checkout`**, **`C-standard` `80/20`**, **`C-hot`**, **`C-hot-skew`**, and **`h-strict`**)

## Full Observed Benchmark Matrix (`results/multisite/c10-bench/c10-summary.json`, 23 Runs)

{build_c10_rows_table()}

![Grafik Tangga Skalabilitas 10-1000 VU](file:///D:/Kuliah/SEM 5/Cloud Computing/Flash-sale_E-Commerce/docs/multisite-redesign/reports/evidence/chart_2_c10_ladder_latency.png)

![Grafik Profil Multi-Workload 1000 VU](file:///D:/Kuliah/SEM 5/Cloud Computing/Flash-sale_E-Commerce/docs/multisite-redesign/reports/evidence/chart_3_c10_1000vu_profiles.png)

## Honest Gate Classification vs `07_ACCEPTANCE_CRITERIA.md`

| Gate Criteria (`07_ACCEPTANCE_CRITERIA.md`) | Measured Outcome | Verdict |
|---|---|---|
| Technical Error Rate `< 5%` (`< 1%` target) across `10..1000 VU` | Max `0.25%` (`1000vu-c-hot-skew-r1`), `0.00%–0.07%` on all other 21 runs | **PASS** |
| Read-only `1,000 VU browse` & `Catalog p95 <= 1,000 ms` | **`3,158.17 req/s`** (`0.00%` err, `p95 = 231.87 ms`); max catalog p95 across all 23 runs = **`527.34 ms`** | **PASS** |
| `50 vs 500` Tight Race (`SKU 2`, `50` units split `17/17/16`) | **{race['commits']} commits**, **{race['soldOutRejects']} `SOLD_OUT`**, **{race['localStockRejects']} `LOCAL_STOCK_UNAVAILABLE`**, `0` tech err, `0` negative stock | **PASS** |
| Repeatability variance across paired `r1`/`r2` runs | `< 4.4%` RPS/confirmed delta on `Workload A`, `< 1.5%` on `C-standard` / `c-hot` / `c-hot-skew` | **PASS** |
| `23/23` Post-run global SQL/API consistency audits | `negative_stock = 0`, `stock_mismatches = 0`, `duplicate_keys = 0`, `duplicate_order_ids = 0`, `quota_violations = 0` | **PASS** |
| **`checkout p95 <= 1,000 ms` on sustained `1,000-VU × 60s` trials** | `10–200 VU` pass (`41.6–808.6 ms`); **`1,000 VU Workload A (95/5)` = `1,262.7 / 1,325.4 ms`**; `C-standard` = `5,332.9 / 6,166.2 ms`; `c-hot` = `5,326.1 / 5,717.1 ms`; `c-hot-skew` = `4,557.7 / 4,593.6 ms`; `h-strict` = `4,593.5 ms` | **PARTIAL** |

## Summary & Root Cause of `PARTIAL` Classification

Every functional invariant, transaction atomicity guarantee, idempotency replay (`2,051` duplicates on `1000vu-h-strict-r1`), conflict rejection (`861`), escrowed stock exhaustion behavior (`5,374–5,533` `LOCAL_STOCK_UNAVAILABLE` on `c-hot-skew`), and low error tolerance (`0.00%–0.25%`) **passed cleanly**. However, on **one Windows laptop running `3` active primary shards + `3` synchronous standbys (`6` PostgreSQL containers + `6` Pgpool containers + load generator `k6`)**, continuous write pressure at `1,000` concurrent VUs (`250 ms` think time) saturates row locks and synchronous WAL disk flush around `~140–215 conf/s`, causing checkout `p95` queuing above `1,000 ms`. Achieving sub-`1,000 ms` `p95` under unthrottled `1,000 VU` constant bombardment requires scaling out beyond `3` shards on dedicated nodes/hosts (`C12`) or adding an edge queue/waiting-room.
"""
(CHECKPOINTS / 'C10.md').write_text(c10_md, encoding='utf-8')

# ------------------ 2. UPDATE C11.md ------------------
dr = c11['results']
sched_mgr = c11_sched['managerSchedule']
sched_d = c11_sched['daemonLatestTick']
c11_md = f"""# Checkpoint C11 Evidence — Multi-Site Disaster Recovery Matrix, Scheduled Backups & ACK-Level RPO/RTO Audit

- **Timestamp:** `{c11['timestamp']}` (DR Matrix) · `{c11_sched['verifiedAt']}` (Scheduled Automated Backups)
- **Status:** **`PASS`** (15/15 DR scenarios + automated scheduled backups & pruning verified)
- **Isolated DR Project Used:** `teduh-ms-dr` (port `18808`) for destructive tests; live default `teduh-multisite` left healthy and untouched afterwards; scheduled backup loop verified directly inside `teduh-multisite-recovery-backup-1`.

## 1. Executed Scenario Matrix Results (`15/15` PASS, `ok: true`)

| Scenario | Fault Injected & Flow | Verified Empirical Outcome (`results/multisite/c11-dr/c11-dr-verification.json`) | Verdict |
|---|---|---|---|
| **`DR-S01`** | `SIGKILL` backend `backend-j-1` mid-traffic + idempotent retry | `ackedCount: {dr['DR-S01']['ackedCount']}`, `errorCount: 0`, `idempotentReplayPreserved: true` | **PASS** |
| **`DR-S02`** | Sequential Primary `pg-a-j` then `pg-b-s` crash + failback | `ackedVerified: {dr['DR-S02']['ackedVerified']}`, `missing: 0`, `mismatches: 0` | **PASS** |
| **`DR-S03`** | Network partition `xsite-db` & `j-data` on `pg-a-j` + hard fencing | `fencedOldWriterExitCode: 78`, `recoveredProtected: true` | **PASS** |
| **`DR-S04`** | **Whole Site J site loss** during active checkout driver | **`rtoMs: {dr['DR-S04']['rtoMs']}` (`{dr['DR-S04']['rtoMs']/1000:.1f}s <= 300s`)**, `ackedDuringAndAfter: {dr['DR-S04']['ackedDuringAndAfter']}`, `missing: 0` | **PASS** |
| **`DR-S05`** | **Whole Site S site loss** during active checkout driver | **`rtoMs: {dr['DR-S05']['rtoMs']}` (`{dr['DR-S05']['rtoMs']/1000:.1f}s <= 300s`)**, `ackedVerified: {dr['DR-S05']['ackedVerified']}`, `missing: 0` | **PASS** |
| **`DR-S06`** | Attempted stale old primary (`pg-a-j`) boot post-DEGRADED | `stalePrimaryDeniedExit78: true`, `pg_rewind` on shards `a,b,c -> PROTECTED` | **PASS** |
| **`DR-S08`** | **`80 VU` k6 burst during complete Site J site outage** | Site S surviving `DEGRADED` mode completed burst cleanly (`auditOk: true`) | **PASS** |
| **`DR-ELASTIC`** | Site loss at `N=4 (d)`, at `N=2 (c,d retired)`, and mid-migration (`fenced`) | `lossAt4Ok: true`, `lossAt2Ok: true`, `midMigSiteLossAndResumeOk: true`, `auditOk: true` | **PASS** |
| **`DR-S09`** | **TOTAL Dual-Site DB Volume Wipe (`pg-{{a,b,e}}-{{j,s}}`), Recovery Intact** | Restored 3 shards via global cut + WAL replay: **`rtoSeconds: {dr['DR-S09']['rtoSeconds']}s` (`<= 300s`)**, **`{dr['DR-S09']['postCutWalRecovered']}/{dr['DR-S09']['postCutWalRecovered']}` post-cut WAL ACKs recovered (`postCutMissing: 0`)**, `postRestoreOrders: {dr['DR-S09']['postRestoreOrders']}`, `negativeStock: 0` | **PASS** |
| **`DR-S07`** | Dual-copy shard `a` loss **WITHOUT WAL replay** (`walReplay: false`) | **`rtoSeconds: {dr['DR-S07']['rtoSeconds']}s` (`PASS`)**, **`rpoBoundaryAgeSeconds: {dr['DR-S07']['rpoBoundaryAgeSeconds']}s` (`timingVerdict.rpo = FAIL > 60s`)**, `uncapturedPostCutOrderExcluded: true`, `auditOk: true` | **PASS** |
| **`DR-C01`** | Stop Pgpool `pool-a-j` | `pool-a-s` continued serving primary without spurious DB failover; `pool-a-j` recovered | **PASS** |
| **`DR-C02`** | Stop BOTH `redis-cache-j` & `redis-cache-s` | `/api/products` returned `200 OK` with header `X-Catalog-Cache: BYPASS` | **PASS** |
| **`DR-C03`** | Stop BOTH `edge-j` & `minio-j` | Assets returned `200 OK` via `X-Edge-Site: site-s` -> `minio-s` | **PASS** |
| **`DR-C04`** | `global-router` restart + held `topology.lock` | Router back in **`{dr['DR-C04']['globalRouterRecoveryMs']} ms`**; controller fail-closed on held lock | **PASS** |
| **`DR-C05`** | Commit doubt retry with identical `Idempotency-Key` | Order `1000000000340` returned `200 DUPLICATE` without double charge | **PASS** |

## 2. Scheduled Automated Backups & Retention Pruning (`results/multisite/c11-dr/c11-scheduled-backup.json`)

- **Container Daemon (`scripts/multisite/recovery-backup-loop.sh` inside `recovery-backup`):**
  - Interval: **`FLASH_BACKUP_INTERVAL={sched_d['intervalSec']}s`**, retention **`{sched_d['retention']}`** snapshots.
  - Latest live daemon run `{sched_d['scheduleId']}` (`{sched_d['timestamp']}`): backed up **{sched_d['activeBackedUp']}/3** active shards dynamically discovered from `/runtime/topology-manifest.json`, verified **{sched_d['verified']}/3** (`pg_restore --list` = `74` TOC entries per shard + SHA-256 checksum + archived WAL tracking).
- **Physical + Logical Scheduled Cut Controller (`node scripts/multisite/backup-manager.cjs schedule 3 2 3 schedtest`):**
  - Executed `{len(sched_mgr['runs'])}` consecutive global physical (`pg_basebackup`) + logical (`pg_dump`) cuts with SHA-256 & `pg_restore --list` validation (`verifiedOk: true` on all 3 ticks) and automatically pruned oldest cut (`{sched_mgr['runs'][-1]['prunedCuts'][0]}`) while retaining the latest `2`.
"""
(CHECKPOINTS / 'C11.md').write_text(c11_md, encoding='utf-8')

# ------------------ 3. REPORT CONTENT SECTIONS (REUSED IN P3-P6 & MASTER REPORT) ------------------
chap1_md = """## Bab I (P1) — Spesifikasi Arsitektur Multi-Site & Rancangan Disaster Recovery Plan (DRP) Awal

### 1.1 Proses Bisnis & Ruang Lingkup Aplikasi TEDUH Flash Sale
Aplikasi **TEDUH Flash Sale E-Commerce** melayani penjualan kilat (*flash sale*) **8 produk kurasi rumah dan gaya hidup** dengan total persediaan awal baku **`940` unit** (`FS-PHONE-01`: 200, `FS-LAPTOP-02`: 50, `FS-HEADSET-03`: 300, `FS-PANCI-04`: 120, `FS-TOPLES-05`: 90, `FS-LAMPU-06`: 40, `FS-SELIMUT-07`: 80, `FS-BANTAL-08`: 60) dan batas kuota per akun (`max_per_user` `1–2` unit):
1. **Identitas Demo & Sesi Terbagi:** Pembeli memilih akun demo (`Alya Demo`, `Bima Demo`, `Citra Demo`, atau pembeli sintetik `1000–3999` khusus skrip uji saat flag diaktifkan) lewat `POST /api/session/demo-login`. Token sesi `flash_demo` disimpan di klaster **Redis Sentinel** terdistribusi.
2. **Alamat Read-Only & Simulasi Pembayaran:** Alamat pengiriman disimpan di shard pemilik pembeli (*owner shard*) dan dicatat (*snapshot*) ke tiap baris `orders.delivery_address`; pembayaran memakai simulasi (`QRIS`, `VA`, `E_WALLET`) dan seluruh total harga dihitung di PostgreSQL (`NUMERIC(12,2)`).
3. **Keranjang Multi-Item Atomik & Idempotensi:** Tiap permintaan `POST /api/flashsale/checkout` wajib membawa header `Idempotency-Key` UUID v4. Commit pertama menghasilkan `201 CREATED`, percobaan ulang payload identik mengembalikan `200 DUPLICATE`, dan pemakaian ulang kunci untuk user/payload berbeda ditolak `409 IDEMPOTENCY_CONFLICT`.

### 1.2 Keputusan Arsitektur Inti Revision 2 (`ADR-01` s.d. `ADR-14`)
- **`ADR-01` Penolakan Global Single-Primary:** Menindaklanjuti evaluasi dosen dan temuan historis R4, beban tulis transaksi dipisah ke beberapa shard database independen — tidak dikembalikan ke satu primary tunggal.
- **`ADR-02` Multi-Site Elastic Sharding (`N` Konfigurabel, Baku `3`):** Tiga shard aktif baku (`a, b, c`; minimum `2`, batas lokal `4`+, dapat ditingkatkan) ditempatkan simetris pada situs logis **Site J** (`a, c` primary; `b` sync standby) dan **Site S** (`b` primary; `a, c` sync standby). Mendukung siklus elastis `3→4→3→2→3`.
- **`ADR-03` & `ADR-06` Buyer-Affinity Sharding + Escrowed Stock + Key Partitioning:**
  - Bucket pembeli stabil di `4,096` virtual bucket: `(buyer_id * 37) mod 4096`.
  - Stok per SKU dibagi disjoin ke tiap shard aktif (*escrowed rights*); sequence order ID terisolasi per blok `10^12` (`shard_seq * 10^12 + 1`).
  - Kepemilikan `Idempotency-Key` dipartisi terpisah di `uint32_be(sha256(uuid)) mod 4096` tanpa tabel registry global.
- **`ADR-04`, `ADR-12`, `ADR-13` Pgpool-II Per Shard Per Situs & Resolver Sentinel Eksplisit:** Endpoint Pgpool v4.6 (`pool-<shard>-<site>`) pada `alpine:3.22` dengan `app_name_redirect_preference_list = 'teduh-writer:primary,teduh-catalog:standby'`, serta modul `sentinel-redis.js` dengan kuorum `2/3` Sentinel dan pemeriksaan live `ROLE = master`.
- **`ADR-05`, `ADR-08`, `ADR-09` Mode Durabilitas, Dual MinIO & Zona Recovery Terpisah:** `PROTECTED` memakai `synchronous_commit = on` lintas situs; perpindahan ke `DEGRADED` hanya diizinkan setelah fencing keras (`.fenced` exit code `78` + `topology.lock`).
"""

chap2_md = f"""## Bab II (P2) — Kontainerisasi Multi-Site, Topologi Jaringan, Pgpool-II & Manajemen Sesi Terdistribusi

### 2.1 Topologi Layanan & Pemisahan Zona (`31` Kontainer Sehat di `N = 3`)
Berdasarkan verifikasi live ([c2-verification.json](../../../results/multisite/c2-infra/c2-verification.json)), konfigurasi baku `docker-compose.yml` + `docker-compose.shards.generated.yml` menjalankan **`{c2['totalContainers']}` kontainer sehat**: **`{c2['countsBySite']['site-j']}` di Site J**, **`{c2['countsBySite']['site-s']}` di Site S**, dan **`{c2['countsBySite']['recovery']}` di zona kendali/recovery** di atas **`11` jaringan Docker terisolasi** (`global-ingress`, `j/s-app`, `j/s-data`, `j/s-assets`, `xsite-db`, `xsite-session`, `xsite-assets`, `recovery-net`) serta **`15` volume persisten**.

> **Batasan Fisik Lokal (Single Physical Host):** Ketiga zona logis berbagi satu host Windows 11 / WSL2 (`12` vCPU, `15,48 GiB` RAM Docker). Pemisahan ini memvalidasi domain kegagalan jaringan, volume, dan *split-brain fencing* secara lokal, tetapi **bukan** redundansi geografis fisik multi-DC nyata.

| Lapisan | Zona Site J | Zona Site S | Zona Kontrol / Recovery | Spesifikasi & Peran |
|---|---|---|---|---|
| **Global Router** | — | — | `global-router` (`nginx:1.28-alpine`, `127.0.0.1:8080`, `96m`) | Gerbang publik, *backlog 4096*, *keepalive 256*, failover situs pasif |
| **Site Ingress** | `ingress-j` (`96m`) | `ingress-s` (`96m`) | — | Proxy ke `backend-{{j,s}}` (`/api/`) & `edge-{{j,s}}` (`/assets/`) |
| **Stateless App** | `backend-j` (`2` default, elastis `1–6`, `192m`) | `backend-s` (`2` default, elastis `1–6`, `192m`) | — | Express REST API, cache `topology-manifest` (`250ms`), router shard |
| **Pgpool-II** | `pool-{{a,b,c}}-j` (`128m`) | `pool-{{a,b,c}}-s` (`128m`) | — | Pool `64` children (`max_pool=2`), R/W split via `application_name` |
| **PostgreSQL 16** | `pg-a-j` (Pri), `pg-b-j` (Sync), `pg-c-j` (Pri) (`448m`) | `pg-a-s` (Sync), `pg-b-s` (Pri), `pg-c-s` (Sync) (`448m`) | — | Transaksi terisolasi per shard; replikasi sinkron `FIRST 1` (`PROTECTED`) |
| **Redis Session & Sentinel** | `redis-session-j`, `redis-sentinel-j` | `redis-session-s`, `redis-sentinel-s` | `redis-sentinel-r` | Sesi terbagi lintas situs + kuorum `2/3` Sentinel |
| **Redis Cache** | `redis-cache-j` (`48m` LRU) | `redis-cache-s` (`48m` LRU) | — | Cache katalog `500 ms` TTL + *single-flight miss coalescing* |
| **Origin & CDN** | `minio-j` (`256m`), `edge-j` (`64m`) | `minio-s` (`256m`), `edge-s` (`64m`) | `asset-admin` (`mc`) | Dual MinIO (`28` aset SHA-256) + dual Nginx edge (`100m` LRU) |
| **Backup & Orkestrasi** | — | — | `recovery-backup` (`128m`) + kontroler host | Daemon backup 30s (`pg_dump`), `pg_basebackup`, arsip WAL, `ha-coordinator`, `db-scaler` |

### 2.2 Verifikasi Pemisahan Baca/Tulis Pgpool-II (`C3`), Sesi Redis (`C5`) & Kepemilikan Data (`C4`)
1. **Routing Baca/Tulis (`c3-verification.json`):** Uji `pg_is_in_recovery()` sebelumnya selalu dikirim ke primary karena fungsi tersebut `VOLATILE`. Verifikasi dengan `inet_server_addr()` (`STABLE`) membuktikan **`15/15` kueri `teduh-catalog` tepat menuju Standby** dan **`15/15` kueri `teduh-writer` tepat menuju Primary** di seluruh **6 endpoint `pool-{{a,b,c}}-{{j,s}}`**. Saat standby `pg-a-s` dimatikan, kedua pool fallback ke primary lalu kembali memakai standby dalam `3,590 ms` setelah `pcp_attach_node`.
2. **Sesi Redis Sentinel (`c5-verification.json`):** Perbaikan `sentinel resolve-hostnames no` dan sinkronisasi IP container menghindari bug DNS libc `10s` hang (`+tilt`) serta IPAM drift antar-restart. Failover otomatis `redis-session-j → redis-session-s` berlangsung **`{c5['sentinelSessionFailover']['failoverMs']:,} ms`** dengan kuorum **`3/3`**, mempertahankan sesi aktif (`200 OK`) saat replica backend maupun master Redis dihentikan. Catalog cache menekan burst `20` permintaan bersamaan menjadi **`1 MISS + 19 HIT/Coalesced`** dan fallback bersih (`BYPASS`) saat kedua Redis cache mati.
3. **Verifikasi Transaksi Multi-Shard (`c4-verification.json`):** Uji konkurensi idempoten menghasilkan `{c4['retryConcurrency']['created']}` order `201` (`{c4['retryConcurrency']['orderId']}`) dan `{c4['retryConcurrency']['duplicates']}` replay `200 DUPLICATE`, penolakan `409 IDEMPOTENCY_CONFLICT` lintas user maupun lintas payload (`status 409`), penolakan kuota `409 USER_LIMIT`, akurasi `409 LOCAL_STOCK_UNAVAILABLE` sambil meng-rollback item keranjang lain, serta balapan **`1` unit terakhir vs `10` pekerja konkuren (`{c4['lastUnitRace']['winners']}` pemenang, `{c4['lastUnitRace']['soldOut']}` `SOLD_OUT`, `{c4['lastUnitRace']['localUnavailBeforeCommit']}` `LOCAL_STOCK_UNAVAILABLE`, `0` oversell)**.
"""

chap3_md = f"""## Bab III (P3) — Optimasi Bottleneck C9, Uji Skalabilitas C10 (`10–1000 VU`), Autoscaling `3→4→3→2→3` & Pemodelan 1 Juta Pengguna

### 3.1 Siklus Optimasi Bottleneck `C9` (`Cand 0 → Cand 3a vs 3b`)
Evaluasi historis R4 maupun pengukuran awal `C9` membuktikan bahwa menambah application backend semata **tidak** menghilangkan *write bottleneck* saat antrean tetap mengerucut ke satu DB/kunci baris:

| Kandidat Tuning | Perubahan Arsitektural | Hasil Uji `1000 VU Standard`, `30s`, `3 Shards` |
|---|---|---|
| **Cand 1** (`c9-cand1`) | Sync IP Sentinel + Nginx (`worker_connections 8192`, `backlog 4096`, `keepalive 256/128`, ramp `5s`) | `503 SESSION_UNAVAILABLE` turun ke `0`, `browse` murni tembus `2,864.8 req/s` (`0%` err). Checkout masih terkena `0.87%` error DB (`11` SQL RTT/`tx`). |
| **Cand 2** (`c9-cand2`) | Koalesensi SQL checkout **`11 → 6` RTT**, `PGPOOL_NUM_INIT_CHILDREN=64`, `writerMax=12`, PG `448m` | Technical error turun **`0.87% → {c9_cand2['technicalErrors']['pct']:.2f}%`**, order konfirmasi naik `{c9_cand1['throughput']['createdOrders']:,} → {c9_cand2['throughput']['createdOrders']:,}`, tetapi `writerMax=12` menimbulkan `70–74` total *lock waits* (`catalog p95 = {c9_cand2['latencyMs']['catalog']['p95']:.1f} ms`). |
| **Cand 3a (Diadopsi)** | Penurunan `MULTISITE_WRITER_POOL_MAX = 6` per worker (`c9-cand3`) | *Lock waits* turun drastis ke `16–23`, mencetak **`{c9_cand3a['throughput']['createdOrders']:,}` orders (`{c9_cand3a['throughput']['confirmedPerSec']:.2f} conf/s`, `0.00%` error)**, serta memangkas `catalog p95` `-45.1%` ke **`{c9_cand3a['latencyMs']['catalog']['p95']:.1f} ms`**. |
| **Cand 3b (Bukti Kontra)** | Ekspansi backend **`2+2 → 3+3`** pada `3` shard yang sama | **Throughput justru TURUN `-9.2%`** (`{c9_cand3a['throughput']['createdOrders']:,} → {c9_cand3b['throughput']['createdOrders']:,}` orders, `{c9_cand3b['throughput']['confirmedPerSec']:.2f} conf/s`), membuktikan antrean *row lock* PostgreSQL hanya terpecahkan dengan menambah shard DB (`db-scaler.cjs`). |

![Grafik Optimasi Bottleneck C9](file:///D:/Kuliah/SEM 5/Cloud Computing/Flash-sale_E-Commerce/docs/multisite-redesign/reports/evidence/chart_1_c9_optimization.png)

### 3.2 Matriks Benchmark `C10` Lengkap (`23` Pengujian: `10/100/500/1000 VU` + Profil `60s` Berulang)
Seluruh uji dijalankan menembus `global-router` pada topologi baku `3` shard (`a, b, c`), `2+2` backend, mode replikasi sinkron **`PROTECTED`**:

{build_c10_rows_table()}

![Grafik Tangga Skalabilitas C10](file:///D:/Kuliah/SEM 5/Cloud Computing/Flash-sale_E-Commerce/docs/multisite-redesign/reports/evidence/chart_2_c10_ladder_latency.png)

![Grafik Perbandingan 6 Profil 1000 VU](file:///D:/Kuliah/SEM 5/Cloud Computing/Flash-sale_E-Commerce/docs/multisite-redesign/reports/evidence/chart_3_c10_1000vu_profiles.png)

- **Uji Balapan Stok Ketat `50 vs 500` (`SKU 2`, `50` unit disebar `17/17/16`, `50` VU × `10` iter):** Tepat **`{race['commits']}` order terkonfirmasi**, **`{race['soldOutRejects']}` `409 SOLD_OUT`**, **`{race['localStockRejects']}` `409 LOCAL_STOCK_UNAVAILABLE`**, `0%` error teknis, dan `0` pelanggaran stok/audit.
- **Evaluasi Jujur Klasifikasi `PARTIAL` pada `C10 / G9`:** Seluruh target fungsional (`0.00%–0.25%` error teknis `<< 5%`, `1,000 VU browse 3,158 req/s`, `catalog p95 <= 527 ms`, `2,051` idempoten replay pada `h-strict`, `23/23` audit SQL `negative_stock = 0`) lulus sempurna. Namun, gate latensi **`checkout p95 <= 1,000 ms`** (`07_ACCEPTANCE_CRITERIA.md`) hanya terpenuhi hingga `100–200 VU` (`70–809 ms`), sedangkan pada **`1,000 VU` konstan `60` detik** di `1` host laptop (3 shard), latensi ekor checkout tercatat **`1,262.7–1,325.4 ms`** pada `Workload A (95/5)` dan **`4,557.7–6,166.2 ms`** pada `C-standard / c-hot / c-hot-skew / h-strict`. Oleh karena itu `C10` dicatat secara jujur sebagai **`PARTIAL`**.

### 3.3 Elastisitas Backend, Database `3→4→3→2→3` (`C8`) & Ketahanan Kegagalan Migrasi
Kontroler elastisitas eksternal (`db-scaler.cjs`, `live-migration.cjs`, `backend-scaler.cjs`) berjalan terpisah dari jalur request HTTP:
1. **Gerbang Kebijakan Multi-Sinyal (`c8-2-verification.json`):** Menolak scale-out saat CPU DB naik sendirian tanpa tekanan transaksi/pool (`CPU_ONLY_NOT_DB_SCALE`), membedakan saturasi backend vs saturasi DB (`BACKEND_SATURATION`), serta mematuhi histeresis (`streak >= 2`), cooldown, blokir saat DR (`DR_ACTIVE_OR_UNPROTECTED`), batas RAM (`maxRamMb <= 5,200`), batas atas `maxShards=4`, dan lantai `minShards=2`.
2. **Siklus Hidup Database Terbukti (`{ ' -> '.join(c84['lifecycle']) }`):**
   - **Scale-Out `3 → 4` (`c8-3`, `scaleOutMs: {c83['scaleOutMs']} ms`):** Provisioning shard `d` (`site-s/site-j`), migrasi bucket & stok aman, transaksi nyata **`orderId: {c83['orderOnD']['id']}`** pada shard `d`, audit `0` pelanggaran.
   - **Scale-In `4 → 3 → 2` & Penahanan Volume (`c8-4`):** Kuras penuh bucket, *key bindings*, dan hak stok dari shard `d` lalu `c`; `minFloorBlocked` menahan `2 → 1` (`MIN_SHARDS_FLOOR_REACHED`); volume Docker `pg-{{c,d}}-{{j,s}}-data` tetap disimpan untuk audit forensik.
   - **Pemulihan Kembali `2 → 3` (Shard `e`) & Injeksi Kegagalan Migrasi (`c8-5`):** Injeksi henti di fase `fenced` mengembalikan `503 SHARD_MIGRATING` hanya bagi bucket terdampak lalu tuntas ke `finalized` lewat `resumePendingMigration()`; henti fase `debited` (`inFlight: {c85['stockTransferFault']['midCrashInFlight']}`) tetap mencatat `midCrashStockMismatches = 0`.
3. **Skalabilitas Backend Dinamis pada Beban Non-Jenuh DB (`c8-6-verification.json`):** Saat aplikasi masih menjadi pengikat bottleneck (`40` request konkuren ringan), ekspansi backend `2+2 → 3+3` meningkatkan throughput **`+81.1%`** (**`{c86['matchedComparison']['baselineRun2x2']['rps']} → {c86['matchedComparison']['expandedRun3x3']['rps']} req/s`**) dan menekan `p95` **`-62.5%`** (**`{c86['matchedComparison']['baselineRun2x2']['p95Ms']} → {c86['matchedComparison']['expandedRun3x3']['p95Ms']} ms`**) — berlawanan tajam dengan anti-pola `Cand 3b` ketika DB yang jenuh!

![Grafik Elastisitas Backend C8.6 dan RTO DR C11](file:///D:/Kuliah/SEM 5/Cloud Computing/Flash-sale_E-Commerce/docs/multisite-redesign/reports/evidence/chart_4_c8_c11_elasticity_dr.png)

### 3.4 Pemodelan Kapasitas `1.000.000` Pengguna (`C12`, Analitis Terkalibrasi)
Memakai baseline terukur (`789.54 req/s/backend`, `60 conf/s/shard` aman, `3,158.17 req/s` browse, [c12-1m-model.json](../../../results/multisite/c12-capacity/c12-1m-model.json)):

| Skenario Analitis | Parameter Beban | App (`J+S`) | Shard (`N`) | Node PG (`2N`) | Virtual Buckets | Sync WAL WAN | Minimum 1 Situs Bertahan |
|---|---|---:|---:|---:|---:|---:|---|
| **1. 1M Total Pengunjung** (Event 10 Menit) | `25k` VU aktif, `20k read/s`, `500 conf/s` | **`34`** (`17+17`) | **`11`** | **`22`** | `4,096` | `6.14 Mbps` | `42 vCPU` / `33 GiB` RAM |
| **2. 1M Concurrent Human** (Pacing 5s, 90/10) | `1M` VU, `180k read/s`, `20k conf/s` | **`298`** (`149+149`) | **`417`** | **`834`** | **`65,536`** | `245.76 Mbps` | `783 vCPU` / `708 GiB` RAM |
| **3. 1M Concurrent Bot/k6** (0.25s, Linear) | `1M` VU, `1.01M read/s`, `171.8k conf/s` | **`1,672`** (`836+836`) | **`3,579`** | **`7,158`** | **`65,536`** | `2.11 Gbps` | `6,213 vCPU` / `5,795 GiB` RAM |

Model ini mencatat batasan realistis bahwa skenario `1.000.000` pengguna bersifat analitis; di produksi wajib memakai **antrean edge / *waiting room*** untuk stok terbatas (`940` unit) agar arus checkout tetap <= `N × 60 conf/s` serta memperhitungkan latensi jaringan nyata antar-kota (`12–18 ms` RTT).
"""

chap4_md = f"""## Bab IV (P4) — Eksekusi Disaster Recovery, Fencing, Failback, WAL Replay & Penjadwalan Backup Lintas Situs

### 4.1 State Machine Durabilitas & Fencing Anti Split-Brain (`C7`)
Siklus ketahanan beroperasi sebagai *state machine* resmi: `PROTECTED` (`synchronous_commit=on`) → `FENCING/UNKNOWN` → `DEGRADED` (`synchronous_standby_names=''` pasca-`.fenced` exit code `78` + `topology.lock` + bump `incarnation`) → `REPROTECTING` (`pg_rewind` / `pg_basebackup`) → `PROTECTED`:
- **Uji Kegagalan Situs Simetris (`c7-verification.json`):**
  - **Site J Offline Penuh (`failoverMs: {c7['site-jOutage']['failoverMs']} ms` / `{c7['site-jOutage']['failoverMs']/1000:.1f}s`):** `pg-a-j` difence (`exit 78`), `pg-a-s` dan `pg-c-s` dipromosikan, `pg-b-s` bertahan di mode `DEGRADED`, dan `{c7['site-jOutage']['ordersPlacedDegraded']}` order baru berhasil. Pemulihan Site J memakai **`pg_rewind`** + switchover pulang (`recoverMs: {c7['site-jRecovery']['recoverMs']} ms`, `zeroOrderLossVerifiedOnShardA: true`).
  - **Site S Offline Penuh (`failoverMs: {c7['site-sOutage']['failoverMs']} ms` / `{c7['site-sOutage']['failoverMs']/1000:.1f}s`):** Simetris (`pg-b-j` dipromosikan, `{c7['site-sOutage']['ordersPlacedDegraded']}` order sukses saat `DEGRADED`, `recoverMs: {c7['site-sRecovery']['recoverMs']} ms`, seluruh `6/6` Pgpool PCP kembali `up`, `0` pelanggaran).

### 4.2 Matriks 15 Skenario Disaster Recovery `C11` (`DR-S01–S09`, `DR-ELASTIC`, `DR-C01–C05`)
Seluruh skenario dieksekusi pada proyek disposable `teduh-ms-dr` (port `18808`) dengan verifikasi `ACK ledger` eksternal ([c11-dr-verification.json](../../../results/multisite/c11-dr/c11-dr-verification.json)):

| Skenario | Jenis Kerusakan & Pemulihan | Metrik & Audit Terukur (`15/15 PASS`) |
|---|---|---|
| **`DR-S01`** | `SIGKILL` `backend-j-1` mid-traffic | `ackedCount: {dr['DR-S01']['ackedCount']}`, `0` error, replay `200 DUPLICATE` identik |
| **`DR-S02`** | Kill beruntun Primary `pg-a-j` → `pg-b-s` | **`ackedVerified: {dr['DR-S02']['ackedVerified']}`**, `missing: 0`, `mismatches: 0` |
| **`DR-S03`** | Isolasi jaringan `xsite-db & j-data` pada `pg-a-j` | Old writer difence (**`exit 78`**), recovery `PROTECTED` berhasil |
| **`DR-S04`** | **Kegagalan total seluruh kontainer situs Site J** | **`RTO = {dr['DR-S04']['rtoMs']/1000:.1f}s <= 300s`**, `ackedDuringAndAfter: {dr['DR-S04']['ackedDuringAndAfter']}`, **`missing: 0`** |
| **`DR-S05`** | **Kegagalan total seluruh kontainer situs Site S** | **`RTO = {dr['DR-S05']['rtoMs']/1000:.1f}s <= 300s`**, `ackedVerified: {dr['DR-S05']['ackedVerified']}`, **`missing: 0`** |
| **`DR-S06`** | Boot ulang primary usang `pg-a-j` pasca-`DEGRADED` | Ditolak keras **`exit 78`**; normalisasi `pg_rewind` pada 3 shard ke `PROTECTED` |
| **`DR-S08`** | Beban `80 VU k6` selama situs Site J mati total | Site S menyelesaikan burst `standard` (`auditOk: true`) |
| **`DR-ELASTIC`** | Kegagalan situs saat `N=4`, `N=2`, dan tengah migrasi `fenced` | `lossAt4Ok`, `lossAt2Ok`, `midMigSiteLossAndResumeOk`, & audit `true` semua |
| **`DR-S09`** | **Wipe TOTAL kedua situs DB (`pg-{{a,b,e}}-{{j,s}}`)** | Global physical cut + WAL replay: **`RTO = {dr['DR-S09']['rtoSeconds']}s <= 300s`**, **`{dr['DR-S09']['postCutWalRecovered']}/{dr['DR-S09']['postCutWalRecovered']}` ACK pasca-cut pulih (`postCutMissing: 0`)**, `720` total order, `0` negative stock |
| **`DR-S07`** | Wipe kedua node shard `a` **TANPA WAL replay (`walReplay: false`)** | `RTO = {dr['DR-S07']['rtoSeconds']}s` (`PASS`), namun **`rpoBoundaryAge = {dr['DR-S07']['rpoBoundaryAgeSeconds']}s > 60s` (`FAIL RPO`)**; membuktikan mutlaknya arsip WAL berkelanjutan |
| **`DR-C01..C05`** | Crash `pool-a-j`, kedua `redis-cache`, `edge-j+minio-j`, `global-router` (`{dr['DR-C04']['globalRouterRecoveryMs']} ms`), held `topology.lock`, & commit doubt `1000000000340` | Seluruh fallback (`BYPASS`, `edge-s`, fail-closed `EEXIST`, replay `200 DUPLICATE`) **`PASS`** |

### 4.3 Penjadwalan Backup Otomatis, Retensi & Verifikasi Checksum (`c11-scheduled-backup.json`)
- **Loop Terjadwal Kontainer `recovery-backup` ([recovery-backup-loop.sh](../../../scripts/multisite/recovery-backup-loop.sh)):** Berjalan otomatis setiap `FLASH_BACKUP_INTERVAL={sched_d['intervalSec']}s` dengan kebijakan retensi `FLASH_BACKUP_RETENTION={sched_d['retention']}`, menemukan shard aktif secara dinamis dari `/runtime/topology-manifest.json`, mengambil snapshot logis terkompresi (`pg_dump -Fc`), menghitung `sha256sum`, dan memverifikasi keterbacaan via `pg_restore --list`. Tick terbaru `{sched_d['scheduleId']}` mencadangkan & memverifikasi **{sched_d['verified']}/{sched_d['activeBackedUp']}** shard aktif (`74` entri TOC per shard, `0` gagal).
- **Orkestrator Cut Penuh `backup-manager.cjs schedule`:** Menjalankan {len(sched_mgr['runs'])} tick terverifikasi (`pg_basebackup` + `pg_dump` + SHA-256 + `pg_restore --list`) dengan pemangkasan otomatis (*retention pruning*) yang mempertahankan `2` cut terbaru dan menghapus cut usang `{sched_mgr['runs'][-1]['prunedCuts'][0]}`.
"""

chap5_md = f"""## Bab V (P5) — Ketersediaan Dual Object Storage MinIO & Dual Edge Nginx CDN

### 5.1 Arsitektur Aset Terdistribusi Multi-Site (`C6`)
Pada Revisi 2, arsitektur P5 meniadakan SPOF origin MinIO tunggal melalui **dua MinIO independen (`minio-j`, `minio-s`)**, **dua Nginx CDN Edge terisolasi (`edge-j`, `edge-s`, `100m` disk cache, `FLASH_CACHE_TTL=5m`)**, serta **snapshot terverifikasi SHA-256** di zona recovery. Publikasi dikendalikan skrip atomik [assets-admin.sh](../../../scripts/multisite/assets-admin.sh) untuk **`{c6['manifestEntries']}` berkas aset resmi** (`16` WebP produk dasar & berversi `-v1.webp`, `2` branding/banner, dan `10` bundle CSS/JS ber-hash konten di [asset-manifest.sha256](../../../frontend/asset-manifest.sha256)).

### 5.2 Hasil Uji Empiris CDN Edge, Eviksi LRU & Failover (`c6-verification.json`)
1. **Sinkronisasi Origin Dual-Site & Immutability:** Seluruh **`28/28` aset** lolos pencocokan SHA-256 pada `minio-j` dan `minio-s`; bucket produksi bersih (`0` berkas uji sisa — berkas uji `tamper-v1.webp` telah dibersihkan pada tahap C13). Bundle `/assets/bundle/*` mengirimkan `Cache-Control: public, max-age=31536000, immutable`.
2. **Siklus Cache `MISS → HIT → EXPIRED` & Eviksi LRU (`FLASH_CACHE_SIZE=1m`):** Pengujian edge mencatat transisi `MISS → HIT` di Site J & Site S serta `MISS → HIT → EXPIRED` pada `TTL=2s`. Pada pengujian batas kuota `1m` (`76` berkas uji > `1 MiB`), Nginx cache manager menyusutkan penyimpanan ke **`{c6['evictionTest']['edgeDiskFiles'] if 'evictionTest' in c6 else c6['edgeCaching']['evictionTest']['edgeDiskFiles']}` berkas**, menggusur `cache-cap-1.webp` (`MISS`) sementara `cache-cap-75.webp` bertahan (`HIT`).
3. **Failover 3-Tingkat:** Penghentian `edge-j` langsung mengalihkan aset Site J ke `edge-s` (`X-Edge-Site: site-s`); penghentian `minio-j` dengan cache edge dikosongkan membuat `edge-j` mengambil dari backup upstream `minio-s` lalu menyajikan `HIT`; bila kedua edge berhenti, Nginx ingress menjatuhkan rute ke `@asset_backend_fallback` Express.
4. **Kinerja Browse Nyata & Rendering UI:** Pada `1,000 VU browse` (`c10-1000vu-browse`), Edge CDN melayani **`3,158.17 req/s`** (`0.00%` error, `catalog p95 = 231.87 ms`), sementara headless Chrome memuat seluruh `8/8` foto `.webp` produk tanpa error.
"""

chap6_md = f"""## Bab VI (P6) — Evaluasi Komponen As-Built, Matriks Penerimaan Final `C0–C13`, Ketertelusuran Dosen, Panduan Demo & Tanya Jawab Sidang

### 6.1 Klasifikasi Penerimaan Checkpoint Final (`C0–C13`)

| Checkpoint | Gate | Status | Ringkasan Bukti Terukur |
|---|---|---|---|
| **C0** | `G0` | **PASS** | Preflight Docker (`Server 29.9.3`, `12` vCPU, `15,48 GiB` RAM, VHDX `21,34 GiB`), `rapid-mind` & `manajemen-kost` aman |
| **C1** | `G1` | **PASS** | Rekonsiliasi lengkap dokumen Revision 2 (`01`–`11`) + 5 tab diagram `.drawio` tervalidasi XML |
| **C2** | `G2` | **PASS** | Topologi terisolasi **`31` kontainer sehat** (`14` J + `14` S + `3` R), `11` network, `15` volume |
| **C3** | `G2, G3` | **PASS** | `3` shard PostgreSQL 16 `PROTECTED` (`streaming|sync`), **`15/15` split R/W Pgpool** via `inet_server_addr()` |
| **C4** | `G4` | **PASS** | Buyer affinity `(id*37)%4096`, sha256 key partitioning, **`1` vs `10` race (`1` pemenang, `0` violations)** |
| **C5** | `G5` | **PASS** | Kuorum Redis Sentinel `2/3` (`6,528 ms` failover, `3/3` sepakat), catalog `1 MISS + 19 HIT/Coalesced`, fallback `BYPASS` |
| **C6** | `G6` | **PASS** | Dual MinIO + dual Nginx CDN (`28/28` SHA-256, `MISS→HIT→EXPIRED`, LRU `{c6['edgeCaching']['evictionTest']['edgeDiskFiles']}` file, edge/origin failover) |
| **C7** | `G7` | **PASS** | Outage simetris Site J (`43.6s` failover / `101.6s` `pg_rewind`) & Site S (`37.4s` / `78.9s`), `0` loss |
| **C8** | `G8` | **PASS** | Sub-checkpoint **`C8.1–C8.6` PASS**: siklus **`3→4(d)→3→2(a,b)→3(e)`**, resume crash migrasi, elastisitas app `+81.1%` RPS |
| **C9** | `G8/C9` | **PASS** | Perbaikan Sentinel IPAM drift, `11→6` SQL RTT, `writerMax=6` (`5,900` orders / `209.3 conf/s`, `Cand 3b -9.2%`) |
| **C10** | **`G9`** | **`PARTIAL`** | **23 runs**: error `0.00%–0.25%` (`<< 1%`), `browse 3,158 req/s`, `50 vs 500` race (`50/50`), `23/23` audit SQL `OK`; **namun `checkout p95` melampaui `1,000 ms` di `1,000-VU` write saturation lokal** (`Workload A 1,263–1,325 ms`, `C-std 5,333–6,166 ms`) |
| **C11** | `G10` | **PASS** | **`15/15` skenario DR** di `teduh-ms-dr` (Site J `48.5s`, Site S `46.1s`, `DR-S09` `262s` dgn `9/9` WAL ACK pulih, `DR-S07` batas RPO `117s`) + **penjadwal backup `30s` & pruning** (`c11-scheduled-backup.json`) |
| **C12** | `G11` | **PASS** | Kalibrasi model `1.000.000` user: `11` shard (event), `417` shard (`1M` human 5s + `65,536` bucket), `3,579` linier, waiting room |
| **C13** | `G12` | **PASS*** | `docker-compose.yml` multi-site baku, DB bersih `940` unit, MinIO bersih `28/28`, `SESSION_SYNTHETIC_BUYERS=no`, E2E Chromium `PASS`, screenshot & grafik lengkap (*status keseluruhan mewarisi catatan `C10 PARTIAL` untuk latensi `1000-VU` pada single laptop*) |

### 6.2 Bukti Screenshot Antarmuka Live Chromium (Default `940`-Unit Stack)

![Desktop Storefront TEDUH Live via MinIO & Nginx Edge CDN](file:///D:/Kuliah/SEM 5/Cloud Computing/Flash-sale_E-Commerce/docs/multisite-redesign/reports/evidence/ui_desktop_storefront.png)

![Dialog Checkout Multi-Item TEDUH](file:///D:/Kuliah/SEM 5/Cloud Computing/Flash-sale_E-Commerce/docs/multisite-redesign/reports/evidence/ui_checkout_modal.png)

![Invoice Konfirmasi Pesanan PostgreSQL Shard A](file:///D:/Kuliah/SEM 5/Cloud Computing/Flash-sale_E-Commerce/docs/multisite-redesign/reports/evidence/ui_invoice_receipt.png)

![Tampilan Mobile Storefront TEDUH 393x852](file:///D:/Kuliah/SEM 5/Cloud Computing/Flash-sale_E-Commerce/docs/multisite-redesign/reports/evidence/ui_mobile_storefront.png)

![Dashboard Monitor Klaster Multi-Site Live](file:///D:/Kuliah/SEM 5/Cloud Computing/Flash-sale_E-Commerce/docs/multisite-redesign/reports/evidence/ui_monitor_dashboard.png)

### 6.3 Penjelasan Tujuan & Perilaku Setiap Komponen Arsitektur
1. **`global-router` (`nginx:1.28-alpine`):** Titik masuk tunggal `127.0.0.1:8080`, membagi trafik seimbang lintas situs serta failover otomatis; merupakan SPOF demonstrasi single-host.
2. **`ingress-{{j,s}}` (`nginx:1.28-alpine`):** Gerbang situs lokal; mengarahkan `/api/` ke `backend-{{j,s}}` dengan *retry idempoten* dan `/assets/` ke `edge-{{j,s}}` (`proxy_next_upstream` → peer edge → Express).
3. **`backend-{{j,s}}` (`node:20-alpine`):** Layanan aplikasi stateless; merutekan query berdasar `topology-manifest.json` di memori tanpa registry database terpusat (`max_pool=6` untuk `teduh-writer`).
4. **`pool-{{shard}}-{{j,s}}` (`teduh-pgpool:4.6-alpine`):** Menggabungkan connection pooling terpusat dan split read/write otomatis antara node Primary (`teduh-writer`) dan Standby (`teduh-catalog`) tanpa auto-failover liar.
5. **`pg-{{shard}}-{{j,s}}` (`postgres:16-alpine`):** Node shard terpartisi; mempertahankan `PROTECTED` (`FIRST 1` synchronous standby lintas situs) serta menolak stale primary dengan berkas `.fenced` (exit code `78`).
6. **`redis-session-{{j,s}}` & `sentinel-{{j,s,r}}`:** Menyimpan sesi lintas situs dengan failover kuorum `2/3` Sentinel dalam `~6.5s`.
7. **`redis-cache-{{j,s}}`:** Cache baca katalog (`500 ms` TTL + *single-flight coalescing*), jatuh ke `BYPASS` bila mati dan tidak pernah mengotorisasi checkout.
8. **`minio-{{j,s}}` & `edge-{{j,s}}`:** Origin objek statis terverifikasi SHA-256 + CDN Edge LRU lokal (`100m`, `5m` TTL) dengan failover silang situs berlapis.
9. **Control & Recovery Zone (`recovery-backup`, host scripts):** Menjalankan jadwal backup otomatis per `30s` ([recovery-backup-loop.sh](../../../scripts/multisite/recovery-backup-loop.sh)), cut fisik+logis & pruning (`backup-manager.cjs`), arsip WAL `/recovery-wal`, lock `fail-closed` (`topology.lock`), koordinator HA (`ha-coordinator.cjs`), dan autoscaler (`db-scaler.cjs`).

### 6.4 Panduan Demo Live Untuk Asistensi/Sidang
```powershell
# 1. Cek 31 kontainer sehat, topologi 3 shard baku & audit bersih
node scripts/multisite/stack.cjs ps
curl.exe -s http://127.0.0.1:8080/api/health
curl.exe -s http://127.0.0.1:8080/api/stats

# 2. Verifikasi Pgpool read/write routing & CDN header
curl.exe -i -s http://127.0.0.1:8080/api/products | Select-String "X-Read-From|X-Catalog-Cache|X-Site-Id"
curl.exe -I -s http://127.0.0.1:8080/assets/product-images/phone-x-v1.webp | Select-String "X-Cache-Status|X-Edge-Site"

# 3. Verifikasi jadwal backup otomatis & kontroler elastisitas (dry-run)
type .multisite-recovery\\teduh-multisite\\scheduled\\latest.json
node scripts/multisite/db-scaler.cjs observe
node scripts/multisite/db-scaler.cjs step --dry-run

# 4. Demonstrasi outage situs Site J -> Site S (DEGRADED) & failback pg_rewind
node scripts/multisite/ha-coordinator.cjs status
node scripts/multisite/ha-coordinator.cjs failover-site site-j
node scripts/multisite/ha-coordinator.cjs recover-site site-j
```

### 6.5 Daftar Tanya Jawab Sidang Lisan (Oral Defense Q&A)
1. **T: Mengapa kalian memecah database ke shard daripada hanya menambah backend Node.js atau read replica PostgreSQL?**
   - **J:** Read replica hanya melayani baca katalog (`GET /api/products`). Saat `POST /api/flashsale/checkout` mengunci baris stok dan menunggu WAL `synchronous_commit`, single primary menjadi penghambat tunggal; bukti empiris `Cand 3b` di `C9` menunjukkan penambahan backend `2+2 → 3+3` di atas `3` shard yang sama justru menurunkan confirmed order `-9.2%` (`5,900 → 5,357`).
2. **T: Bagaimana mencegah 2-Phase Commit lintas shard ketika 1 pembeli memasukkan banyak produk ke keranjang?**
   - **J:** Dengan *buyer-affinity sharding* `(buyer_id * 37) mod 4096` dipasangkan dengan *disjoint escrowed SKU rights* di setiap shard. Semua produk milik shard pembeli dikunci & dibeli secara atomik dalam **1 transaksi ACID lokal** di shard tunggal.
3. **T: Bagaimana idempotensi global tetap dijamin tanpa menulis setiap checkout ke satu database pusat?**
   - **J:** Kepemilikan `Idempotency-Key` dipartisi deterministik via `uint32_be(sha256(uuid)) mod 4096` (`ADR-06`). Apabila `keyShard !== buyerShard`, pengikatan kunci dilakukan di `keyShard` lebih dulu dengan penolakan `409 IDEMPOTENCY_CONFLICT` lintas user/payload sebelum commit di `buyerShard`.
4. **T: Mengapa status `C10 / G9` dilaporkan sebagai `PARTIAL` bukan `PASS` penuh?**
   - **J:** Kejujuran pengukuran di atas klaim: meskipun error rate di `1,000 VU × 60s` tetap `0.00%–0.25%` dan seluruh audit SQL (`0` negative stock / `0` mismatches) lulus 100%, `checkout p95` pada satu laptop (`3` shard + `k6` berbagi 12 vCPU host) melewati batas `1,000 ms` (`1,263–1,325 ms` pada `Workload A 95/5`, dan `4,558–6,166 ms` pada beban tulis intensif). Skala produksi sub-detik di `1,000+` req tulis/detik memerlukan shard tambahan pada host terpisah (`C12`) atau mekanisme *waiting room*.
5. **T: Mengapa memilih `4,096` virtual bucket daripada langsung `user_id mod jumlah_shard`?**
   - **J:** Formula `id mod N` merusak hampir seluruh pemetaan pembeli begitu `N` berubah (`3→4→2`). Dengan bucket virtual berversi di `topology-manifest.json`, scale-out/scale-in hanya memindahkan subset bucket secara aman (`planned → draining → fenced → staged → verified → activated → finalized`).
6. **T: Bagaimana menjamin tidak ada dua primary aktif (*split-brain*) bila jaringan Site J–Site S putus?**
   - **J:** Sebelum mempromosikan standby ke `DEGRADED`, koordinator mengunci `topology.lock`, menulis penanda `.fenced` (memaksa container lama keluar `exit 78`), memutus koneksi jaringan lama, dan mewajibkan `pg_rewind` saat node lama kembali sebelum kembali ke `PROTECTED`.
7. **T: Bagaimana menjamin backup tidak kehilangan data seperti `DR-T02` (175/303 ACK hilang) pada versi terdahulu?**
   - **J:** Kombinasi replikasi sinkron `PROTECTED` untuk kegagalan tunggal, cut fisik+logis terverifikasi SHA-256/`pg_restore --list`, daemon snapshot terjadwal tiap `30` detik (`recovery-backup-loop.sh`), dan arsip WAL kontinu (`archive_mode=on`), teruji di `DR-S09` memulihkan `9/9` transaksi pasca-cut (`0` hilang) vs `DR-S07` tanpa WAL replay (`FAIL RPO 117s`).
8. **T: Apakah arsitektur lokal Docker Desktop ini sudah membuktikan kesiapan `1.000.000` user live di lapangan?**
   - **J:** Belum secara live — seluruh kontainer lokal berbagi 1 mesin Windows (`single physical host`). Angka `11` shard (event 10 menit), `417` shard (1M human 5s), dan `3,579` shard linier di `C12` adalah proyeksi kapasitas analitis yang terkalibrasi dari angka terukur `C9/C10`, bukan klaim tes langsung `1.000.000` koneksi di satu laptop.
"""

# Write updated P3, P4, P5, P6 individual reports + Master P1-P6 Consolidated Report (MD + DOCX)
p3_full = f"""# Laporan Praktikum Pertemuan 3 — Uji Beban 10–1000 VU, Optimasi Bottleneck `C9`, Autoscaling `3→4→3→2→3` & Kapasitas 1M (Revision 2)

- **Mata Kuliah:** Cloud Computing — Praktikum Pertemuan 3 (As-Built Revision 2)
- **Kelompok 1:** Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho · **Prodi:** Sistem Informasi, UIN Sunan Ampel Site S
- **Sumber Diagram Editable:** [P3_Elasticity_Backup_AsBuilt.drawio](../diagrams/P3_Elasticity_Backup_AsBuilt.drawio) · [P2_P3_Checkout_Ownership.drawio](../diagrams/P2_P3_Checkout_Ownership.drawio)
- **Klasifikasi Gate C10:** **`PARTIAL`** (`0.00%–0.25%` tech err, `23/23` audit SQL `PASS`, `1000 VU browse 3,158 req/s`; `checkout p95 > 1,000 ms` pada write saturation 1 laptop)

---

{chap3_md}
"""

p4_full = f"""# Laporan Praktikum Pertemuan 4 — Disaster Recovery Execution, Fencing, Failback, Backup Terjadwal & WAL Replay Lintas Situs (Revision 2)

- **Mata Kuliah:** Cloud Computing — Praktikum Pertemuan 4 (As-Built Revision 2)
- **Kelompok 1:** Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho · **Prodi:** Sistem Informasi, UIN Sunan Ampel Site S
- **Sumber Diagram Editable:** [P4_Disaster_Recovery_AsBuilt.drawio](../diagrams/P4_Disaster_Recovery_AsBuilt.drawio) · [P3_Elasticity_Backup_AsBuilt.drawio](../diagrams/P3_Elasticity_Backup_AsBuilt.drawio)

---

{chap4_md}

![Grafik Perbandingan RTO Pemulihan Bencana C7 & C11](file:///D:/Kuliah/SEM 5/Cloud Computing/Flash-sale_E-Commerce/docs/multisite-redesign/reports/evidence/chart_4_c8_c11_elasticity_dr.png)
"""

p5_full = f"""# Laporan Praktikum Pertemuan 5 — Manajemen File Dual MinIO & Content Delivery Network Nginx Edge (Revision 2)

- **Mata Kuliah:** Cloud Computing — Praktikum Pertemuan 5 (As-Built Revision 2)
- **Kelompok 1:** Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho · **Prodi:** Sistem Informasi, UIN Sunan Ampel Site S
- **Sumber Diagram Editable:** [P5_CDN_MinIO_AsBuilt.drawio](../diagrams/P5_CDN_MinIO_AsBuilt.drawio) · [TEDUH_MULTI_SITE.drawio](../diagrams/TEDUH_MULTI_SITE.drawio)

---

{chap5_md}

![Tampilan Katalog & Aset WebP MinIO/CDN Live](file:///D:/Kuliah/SEM 5/Cloud Computing/Flash-sale_E-Commerce/docs/multisite-redesign/reports/evidence/ui_desktop_storefront.png)

![Telemetry Monitor Klaster Menunjukkan Jalur Aset HIT](file:///D:/Kuliah/SEM 5/Cloud Computing/Flash-sale_E-Commerce/docs/multisite-redesign/reports/evidence/ui_monitor_dashboard.png)
"""

p6_full = f"""# Laporan Praktikum Pertemuan 6 — Evaluasi Final As-Built, Penjelasan Komponen, Panduan Demo & Tanya Jawab Sidang (Revision 2)

- **Mata Kuliah:** Cloud Computing — Praktikum Pertemuan 6 (Final Coherent As-Built Defense Package)
- **Kelompok 1:** Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho · **Prodi:** Sistem Informasi, UIN Sunan Ampel Site S
- **Dokumen Matriks:** [FINAL_CHECKPOINT_MATRIX.md](../checkpoint-evidence/FINAL_CHECKPOINT_MATRIX.md) · [08_IMPLEMENTATION_CHECKPOINTS.md](../08_IMPLEMENTATION_CHECKPOINTS.md)

---

{chap6_md}
"""

master_full = f"""# Laporan Akhir Komprehensif — TEDUH Elastic Multi-Site Flash Sale E-Commerce (Pertemuan 1 s.d. 6, Revision 2)

- **Mata Kuliah:** Cloud Computing — Sistem Informasi, UIN Sunan Ampel Site S
- **Kelompok 1:** Afrizal · Ardhiansyah · Luthfion · M. Diwan · Erridho
- **Repositori & Basis Kode:** `master` @ `81109fa05755ca1690746e04592b43ed0bfff215` + implementasi lengkap Revision 2 pada `docker-compose.yml` (`teduh-multisite`)
- **Status Checkpoint Keseluruhan:** `C0–C9, C11–C12` = **`PASS`** · `C10 / G9` = **`PARTIAL`** (seluruh kebenaran transaksi & error `< 0.25%` lulus penuh; `checkout p95 > 1,000 ms` pada beban tulis konstan `1,000 VU` di satu host laptop) · `C13` = **`PASS`** (stack default bersih & E2E Chromium terverifikasi)
- **Diagram Arsitektur Editable (`.drawio`):** [TEDUH_MULTI_SITE.drawio](../diagrams/TEDUH_MULTI_SITE.drawio) (`5` tab: P1/P2 Overview, Checkout & Ownership, P3 Elasticity & Backup, P4 Disaster Recovery, P5 CDN & MinIO)

---

{chap1_md}

---

{chap2_md}

---

{chap3_md}

---

{chap4_md}

---

{chap5_md}

---

{chap6_md}
"""

# Fix Windows image paths in markdown to clean relative POSIX paths (`evidence/...`) for MD compatibility while keeping DOCX loader pointing cleanly
def to_rel_md(txt, prefix):
    return txt.replace('file:///D:/Kuliah/SEM 5/Cloud Computing/Flash-sale_E-Commerce/docs/multisite-redesign/reports/evidence/', prefix)

outputs = [
    (REPORTS / 'P3_StressTest_Autoscaling_1M_Rev2.md', REPORTS / 'P3_StressTest_Autoscaling_1M_Rev2.docx', p3_full),
    (REPORTS / 'P4_Disaster_Recovery_MultiSite_Rev2.md', REPORTS / 'P4_Disaster_Recovery_MultiSite_Rev2.docx', p4_full),
    (REPORTS / 'P5_CDN_MinIO_MultiSite_Rev2.md', REPORTS / 'P5_CDN_MinIO_MultiSite_Rev2.docx', p5_full),
    (REPORTS / 'P6_Evaluasi_Final_Demo_TanyaJawab_Rev2.md', REPORTS / 'P6_Evaluasi_Final_Demo_TanyaJawab_Rev2.docx', p6_full),
    (REPORTS / 'Laporan_Lengkap_TEDUH_MultiSite_P1_P6_Rev2.md', REPORTS / 'Laporan_Lengkap_TEDUH_MultiSite_P1_P6_Rev2.docx', master_full),
]

for md_path, docx_path, raw_txt in outputs:
    rel_txt = to_rel_md(raw_txt, 'evidence/')
    md_path.write_text(rel_txt, encoding='utf-8')
    md_to_docx(rel_txt, docx_path, REPORTS)

# Also rewrite C10.md with clean relative chart links
(CHECKPOINTS / 'C10.md').write_text(to_rel_md(c10_md, '../reports/evidence/'), encoding='utf-8')

print('Generated MD + DOCX reports:', [p.name for _, p, _ in outputs])

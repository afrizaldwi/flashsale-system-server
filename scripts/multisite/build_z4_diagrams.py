import html
from pathlib import Path
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[2]
DIAGRAMS_DIR = ROOT / 'docs' / 'multisite-redesign' / 'diagrams'
OUT_FILE = DIAGRAMS_DIR / 'TEDUH_MULTI_SITE.drawio'


class PageBuilder:
    def __init__(self, page_id, name, width=1520, height=980):
        self.page_id = page_id
        self.name = name
        self.width = width
        self.content_height = height
        self.height = height + 42
        self.cells = []
        self._seq = 10

    def next_id(self, prefix='c'):
        self._seq += 1
        return f'{self.page_id}_{prefix}_{self._seq}'

    def box(self, text, x, y, w, h, *, fill='#f8fafc', stroke='#64748b', fcolor='#0f172a',
            fsize=12.5, bold=False, rounded=True, dashed=False, align='center', valign='middle', parent='1'):
        cid = self.next_id('v')
        style = (
            f'rounded={1 if rounded else 0};whiteSpace=wrap;html=1;'
            f'fillColor={fill};strokeColor={stroke};fontColor={fcolor};fontSize={fsize};'
            f'fontStyle={1 if bold else 0};align={align};verticalAlign={valign};'
            + ('dashed=1;' if dashed else '')
            + ('spacingTop=6;' if valign == 'top' else '')
        )
        self.cells.append(('vertex', cid, parent, text, style, (x, y, w, h)))
        return cid

    def title(self, title_txt, subtitle_txt):
        self.box(
            f'<b>{html.escape(title_txt)}</b>',
            28, 18, self.width - 56, 36,
            fill='none', stroke='none', fcolor='#0f172a', fsize=18, bold=True, align='left',
        )
        if subtitle_txt:
            self.box(
                html.escape(subtitle_txt),
                28, 52, self.width - 56, 24,
                fill='none', stroke='none', fcolor='#475569', fsize=12, align='left',
            )

    def note(self, text, y=None):
        yy = y if y is not None else (self.content_height - 42)
        self.box(text, 28, yy, self.width - 56, 28, fill='none', stroke='none', fcolor='#475569', fsize=11.5, align='left')

    def edge(self, src, tgt, label='', *, color='#475569', dashed=False, width=1.7,
             pts=None, rel_x=0.0, dy=0.0, bidir=False):
        cid = self.next_id('e')
        style = (
            f'edgeStyle=orthogonalEdgeStyle;html=1;strokeColor={color};strokeWidth={width};'
            f'endArrow=block;endFill=1;'
            + ('startArrow=block;startFill=1;' if bidir else '')
            + ('dashed=1;' if dashed else '')
        )
        self.cells.append(('edge', cid, '1', label, style, (src, tgt, pts or [], rel_x, dy)))
        return cid

    def to_diagram_elem(self):
        self.box(
            '<b>Legenda:</b> garis solid = request aktif · garis putus-putus = replikasi / failover / control plane · biru = aplikasi · hijau = database/asset · kuning = recovery/control · zona abu-abu = failure domain situs',
            28, self.content_height + 6, self.width - 56, 28,
            fill='#ffffff', stroke='#cbd5e1', fcolor='#334155', fsize=10.5, align='left',
        )
        diag = ET.Element('diagram', {'id': self.page_id, 'name': self.name})
        mgm = ET.SubElement(diag, 'mxGraphModel', {
            'dx': '1422', 'dy': '794', 'grid': '1', 'gridSize': '10',
            'guides': '1', 'tooltips': '1', 'connect': '1', 'arrows': '1',
            'fold': '1', 'page': '1', 'pageScale': '1',
            'pageWidth': str(self.width), 'pageHeight': str(self.height),
        })
        root = ET.SubElement(mgm, 'root')
        ET.SubElement(root, 'mxCell', {'id': '0'})
        ET.SubElement(root, 'mxCell', {'id': '1', 'parent': '0'})
        for kind, cid, parent, val, style, meta in self.cells:
            if kind == 'vertex':
                x, y, w, h = meta
                el = ET.SubElement(root, 'mxCell', {
                    'id': cid, 'value': val, 'style': style, 'vertex': '1', 'parent': parent,
                })
                ET.SubElement(el, 'mxGeometry', {'x': str(x), 'y': str(y), 'width': str(w), 'height': str(h), 'as': 'geometry'})
            else:
                src, tgt, pts, rel_x, dy = meta
                attrs = {'id': cid, 'value': val, 'style': style, 'edge': '1', 'parent': parent}
                if src:
                    attrs['source'] = src
                if tgt:
                    attrs['target'] = tgt
                el = ET.SubElement(root, 'mxCell', attrs)
                g_attrs = {'relative': '1', 'as': 'geometry'}
                if rel_x:
                    g_attrs['x'] = str(rel_x)
                if dy:
                    g_attrs['y'] = str(dy)
                g = ET.SubElement(el, 'mxGeometry', g_attrs)
                if pts:
                    arr = ET.SubElement(g, 'Array', {'as': 'points'})
                    for px, py in pts:
                        ET.SubElement(arr, 'mxPoint', {'x': str(px), 'y': str(py)})
        return diag


# Styles palette (high readability & zero clutter)
Z_J = dict(fill='#f8fafc', stroke='#64748b', fcolor='#0f172a', fsize=13, bold=True, dashed=True, valign='top')
Z_S = dict(fill='#f8fafc', stroke='#64748b', fcolor='#0f172a', fsize=13, bold=True, dashed=True, valign='top')
Z_R = dict(fill='#fffbeb', stroke='#d97706', fcolor='#78350f', fsize=13, bold=True, dashed=True, valign='top')
B_APP = dict(fill='#eff6ff', stroke='#2563eb', fcolor='#1e3a8a')
B_PG_PRI = dict(fill='#dcfce7', stroke='#16a34a', fcolor='#14532d', bold=True)
B_PG_SYNC = dict(fill='#f1f5f9', stroke='#475569', fcolor='#1e293b')
B_CTRL = dict(fill='#fef3c7', stroke='#d97706', fcolor='#78350f')
B_CDN = dict(fill='#ecfdf5', stroke='#059669', fcolor='#064e3b')
B_ERR = dict(fill='#fee2e2', stroke='#dc2626', fcolor='#7f1d1d')


def p01_master(pb: PageBuilder):
    pb.title(
        '01 | Canonical Full-System Architecture (TEDUH Revision 2 — As-Built Default N=3, 31 Containers)',
        'As-built from docker-compose.yml + topology.cjs. Windows 11 / Docker Desktop WSL2; Engine 16 vCPU / 3.732 GiB RAM. Docker data VHDX on C: Samsung 512 GB NVMe; 2 NVMe drives detected on host.'
    )
    user = pb.box('<b>Customers / Browser / k6 Generator</b><br/>Storefront UI &amp; Monitor (:8080) | REST API + Static WebP/Bundle', 470, 86, 580, 48, **B_APP)
    gr = pb.box('<b>global-router</b> (nginx:1.28-alpine · 96 MiB)<br/>HTTP :8080→:80 · WAF ringan (UA/SQLi/XSS/405)<br/>12 Honeypot · X-Forwarded-For $remote_addr', 450, 154, 620, 60, **B_CTRL)
    pb.edge(user, gr, 'HTTP :8080', color='#2563eb')

    # Site failure boundaries (wide center channel x=718..802 for clean cross-site Redis link)
    pb.box('<b>SITE_J SITE FAILURE DOMAIN</b> (teduh.site=site-j | Nets: j-app, j-data, j-assets)', 24, 224, 692, 526, **Z_J)
    pb.box('<b>SITE_S SITE FAILURE DOMAIN</b> (teduh.site=site-s | Nets: s-app, s-data, s-assets)', 804, 224, 692, 526, **Z_S)

    # Site J components (left->right: edge/minio | backend | redis)
    inj = pb.box('<b>ingress-j</b> (nginx:1.28-alpine 96 MiB)<br/>RR API -&gt; backend-j | /assets/ -&gt; edge-j (backup edge-s)', 200, 266, 350, 48, **B_APP)
    edgej = pb.box('<b>edge-j (Nginx)</b><br/>64 MiB | 100m LRU<br/>TTL 5m | MISS/HIT', 42, 340, 168, 52, **B_CDN)
    minj = pb.box('<b>minio-j (MinIO)</b><br/>256 MiB | 28 assets<br/>SHA-256', 42, 412, 168, 52, **B_CDN)
    bej = pb.box('<b>backend-j x2</b> (384 MiB ea)<br/>Pools w/k/c = 10/8/6<br/>Circuit Breaker per shard<br/>503 POOL_SATURATED<br/>DB role teduh_app / payment 300s<br/>PENDING -&gt; EXPIRED', 236, 326, 260, 126, fsize=10.5, **B_APP)
    cachej = pb.box('<b>redis-cache-j (64 MiB)</b><br/>TTL 500ms', 520, 338, 178, 48, **B_APP)
    sessj = pb.box('<b>redis-session-j (64 MiB)</b><br/>Shared session KV', 520, 390, 178, 48, **B_APP)
    sentj = pb.box('<b>Sentinel-J (32 MiB)</b><br/>Master: teduh-sessions', 520, 442, 178, 50, **B_APP)

    paj = pb.box('<b>pool-a-j</b><br/>Pgpool-II 4.6 · 128 MiB<br/>64 children · max_pool=2', 44, 506, 195, 60, **B_APP)
    pbj = pb.box('<b>pool-b-j</b><br/>Pgpool-II 4.6 · 128 MiB<br/>64 children · max_pool=2', 274, 506, 195, 60, **B_APP)
    pcj = pb.box('<b>pool-c-j</b><br/>Pgpool-II 4.6 · 128 MiB<br/>64 children · max_pool=2', 504, 506, 195, 60, **B_APP)

    pgaj = pb.box('<b>pg-a-j (Primary A)</b><br/>448m | Escrowed SKU Rights A', 44, 572, 195, 50, **B_PG_PRI)
    pgbj = pb.box('<b>pg-b-j (Sync Standby B)</b><br/>448m | Remote Flush Target', 274, 632, 195, 50, **B_PG_SYNC)
    pgcj = pb.box('<b>pg-c-j (Primary C)</b><br/>448m | Escrowed SKU Rights C', 504, 572, 195, 50, **B_PG_PRI)

    # Site S mirrored (left->right: redis | backend | edge/minio) so xsite-session sits cleanly in center gap!
    ins = pb.box('<b>ingress-s</b> (nginx:1.28-alpine 96 MiB)<br/>RR API -&gt; backend-s | /assets/ -&gt; edge-s (backup edge-j)', 970, 266, 350, 48, **B_APP)
    caches = pb.box('<b>redis-cache-s (64 MiB)</b><br/>TTL 500ms', 822, 338, 178, 48, **B_APP)
    sesss = pb.box('<b>redis-session-s (64 MiB)</b><br/>Async replica KV', 822, 390, 178, 48, **B_APP)
    sents = pb.box('<b>Sentinel-S (32 MiB)</b><br/>Quorum 2/3 voter', 822, 442, 178, 50, **B_APP)
    bes = pb.box('<b>backend-s x2</b> (384 MiB ea)<br/>Pools w/k/c = 10/8/6<br/>Circuit Breaker per shard<br/>503 POOL_SATURATED<br/>DB role teduh_app / payment 300s<br/>PENDING -&gt; EXPIRED', 1024, 326, 260, 126, fsize=10.5, **B_APP)
    edges = pb.box('<b>edge-s (Nginx)</b><br/>64 MiB | 100m LRU<br/>TTL 5m | MISS/HIT', 1310, 340, 168, 52, **B_CDN)
    mins = pb.box('<b>minio-s (MinIO)</b><br/>256 MiB | 28 assets<br/>SHA-256', 1310, 412, 168, 52, **B_CDN)

    pas = pb.box('<b>pool-a-s</b><br/>Pgpool-II 4.6 · 128 MiB<br/>64 children · max_pool=2', 822, 506, 195, 60, **B_APP)
    pbs = pb.box('<b>pool-b-s</b><br/>Pgpool-II 4.6 · 128 MiB<br/>64 children · max_pool=2', 1052, 506, 195, 60, **B_APP)
    pcs = pb.box('<b>pool-c-s</b><br/>Pgpool-II 4.6 · 128 MiB<br/>64 children · max_pool=2', 1282, 506, 195, 60, **B_APP)

    pgas = pb.box('<b>pg-a-s (Sync Standby A)</b><br/>448m | Remote Flush Target', 822, 572, 195, 50, **B_PG_SYNC)
    pgbs = pb.box('<b>pg-b-s (Primary B)</b><br/>448m | Escrowed SKU Rights B', 1052, 632, 195, 50, **B_PG_PRI)
    pgcs = pb.box('<b>pg-c-s (Sync Standby C)</b><br/>448m | Remote Flush Target', 1282, 572, 195, 50, **B_PG_SYNC)

    # Recovery & Control Zone (explicitly separate control plane!)
    pb.box('<b>RECOVERY &amp; EXTERNAL CONTROL PLANE</b> (teduh.site=recovery | Net: recovery-net)', 24, 770, 1472, 152, **Z_R)
    rbkp = pb.box('<b>recovery-backup</b> (postgres:16-alpine 128 MiB)<br/>30s scheduled pg_dump + retention 4<br/>pg_basebackup &amp; WAL archive (/recovery-wal)<br/><b>asset-admin</b> (teduh-mc:local, on demand)', 44, 808, 440, 96, **B_CTRL)
    ctrl = pb.box('<b>Configured Control Plane (outside request path)</b><br/>db-scaler.cjs daemon ACTIVE: DB 2–4 shards + Backend 2–4/site (tick 5s)<br/><b>Live check 2026-12-01: running · baseline 3 shards / 2 backends per site</b><br/>live-migration.cjs · ha-coordinator.cjs (.fenced exit 78) · topology.lock', 514, 808, 560, 96, **B_CTRL)
    sentr = pb.box('<b>redis-sentinel-r</b> (redis:7-alpine 32 MiB)<br/>3rd Sentinel voter (quorum 2/3)<br/>+ Docker/HTTP telemetry observer', 1104, 808, 372, 96, **B_CTRL)

    # Edges routed cleanly around boxes
    pb.edge(gr, inj, 'global-ingress', pts=[(760, 220), (34, 220), (34, 290), (200, 290)], color='#2563eb')
    pb.edge(gr, ins, 'global-ingress', pts=[(760, 220), (1486, 220), (1486, 290), (1320, 290)], color='#2563eb')
    pb.edge(inj, bej, '/api/', color='#2563eb')
    pb.edge(inj, edgej, '/assets/', pts=[(200, 290), (126, 290)], color='#059669')
    pb.edge(edgej, minj, 'S3 origin', color='#059669')
    pb.edge(bej, cachej, '', color='#2563eb')
    pb.edge(bej, sessj, '', color='#2563eb')
    pb.edge(bej, paj, '', pts=[(295, 496), (141, 496)], color='#16a34a')
    pb.edge(bej, pbj, '', color='#16a34a')
    pb.edge(bej, pcj, '', pts=[(435, 496), (601, 496)], color='#16a34a')
    pb.edge(paj, pgaj, 'writer', color='#16a34a')
    pb.edge(pcj, pgcj, 'writer', color='#16a34a')
    pb.edge(pbj, pgbj, 'catalog', color='#475569')

    pb.edge(ins, bes, '/api/', color='#2563eb')
    pb.edge(ins, edges, '/assets/', pts=[(1320, 290), (1394, 290)], color='#059669')
    pb.edge(edges, mins, 'S3 origin', color='#059669')
    pb.edge(bes, caches, '', color='#2563eb')
    pb.edge(bes, sesss, '', color='#2563eb')
    pb.edge(bes, pas, '', pts=[(1085, 496), (919, 496)], color='#16a34a')
    pb.edge(bes, pbs, '', color='#16a34a')
    pb.edge(bes, pcs, '', pts=[(1215, 496), (1379, 496)], color='#16a34a')
    pb.edge(pas, pgas, 'catalog', color='#475569')
    pb.edge(pcs, pgcs, 'catalog', color='#475569')
    pb.edge(pbs, pgbs, 'writer', color='#16a34a')

    # Cross-site replication lanes on unobstructed tracks (below pg-b-* at y=700, y=653, y=728)
    pb.edge(pgaj, pgas, 'xsite-db SyncRep Shard A (FIRST 1)', pts=[(141, 700), (919, 700)], color='#16a34a', dashed=True, rel_x=-0.12)
    pb.edge(pgbs, pgbj, 'xsite-db SyncRep Shard B (FIRST 1)', color='#16a34a', dashed=True)
    pb.edge(pgcj, pgcs, 'xsite-db SyncRep Shard C (FIRST 1)', pts=[(601, 732), (1379, 732)], color='#16a34a', dashed=True, rel_x=0.12)
    pb.edge(sessj, sesss, 'xsite-session', color='#2563eb', dashed=True)
    pb.edge(ctrl, rbkp, 'control / recovery cuts', color='#d97706', bidir=True)
    pb.edge(ctrl, sentr, 'telemetry + quorum 2/3', color='#d97706', bidir=True)

    _runtime_resource_note(pb, y=924, h=58, fsize=7.8)


def p02_business_process(pb: PageBuilder):
    pb.title(
        '02 | End-to-End Customer Flash-Sale Business Process (Storefront -> Checkout -> Audit)',
        'Actual implemented application behavior preserving finite 940-unit inventory, per-buyer quotas, and simulated payments.'
    )
    steps = [
        ('1. Buka Storefront\nhttp://127.0.0.1:8080\n(global-router -> ingress)', B_APP),
        ('2. Browse Katalog & Aset\nGET /api/products (500ms cache)\n+ GET /assets/*.webp via CDN', B_CDN),
        ('3. Pilih Identitas Demo\nPOST /api/session/demo-login\n(Alya/Bima/Citra; Redis Sentinel)', B_APP),
        ('4. Pilih 1-8 SKU & Qty\nMulti-item cart (qty 1-100)\nCek batas max_per_user', B_APP),
        ('5. Tinjau Alamat Snapshot\nRead-only default_address\ndari owner shard (ruang lingkup P1)', B_CTRL),
        ('6. Pilih Pembayaran Simulasi\nQRIS / BANK_TRANSFER / E_WALLET\nHarga dihitung di PostgreSQL', B_CTRL),
        ('7. Kirim Checkout Atomik\nPOST /api/flashsale/checkout\nHeader: raw UUIDv4 Idempotency-Key', B_PG_PRI),
        ('8. Cek Order & Pembayaran\nGET /api/flashsale/orders/:key\nPOST /api/flashsale/orders/:id/pay\nPENDING → CONFIRMED; timeout 300s → EXPIRED', B_PG_PRI),
    ]
    xs = [36, 400, 764, 1128, 36, 400, 764, 1128]
    ys = [120, 120, 120, 120, 360, 360, 360, 360]
    ids = []
    for (lbl, st), x, y in zip(steps, xs, ys):
        ids.append(pb.box(lbl.replace('\n', '<br/>'), x, y, 320, 108, **st))
    for i in range(3):
        pb.edge(ids[i], ids[i + 1], f'Langkah {i+1}->{i+2}', color='#2563eb')
    pb.edge(ids[3], ids[4], 'Sesi siap & keranjang valid', pts=[(1288, 285), (196, 285)], color='#2563eb')
    for i in range(4, 7):
        pb.edge(ids[i], ids[i + 1], f'Langkah {i+1}->{i+2}', color='#16a34a')

    # Outcomes & guarantees row
    o_ok = pb.box('<b>Checkout Atomik: 201 CREATED / PENDING</b><br/>Default SIMULATED_PAID → CONFIRMED; defer_payment → PENDING<br/>POST /orders/:id/pay confirms; expireStaleOrders → EXPIRED at 300s', 40, 560, 440, 110, **B_PG_PRI)
    o_dup = pb.box('<b>Retry Idempoten: 200 DUPLICATE / 409 CONFLICT</b><br/>Same key+buyer+payload -> struk sama (barrier WAL);<br/>Beda buyer atau payload -> ditolak 409 IDEMPOTENCY_CONFLICT', 530, 560, 460, 110, **B_CTRL)
    o_rej = pb.box('<b>Penolakan Bisnis Jujur (Bukan Error Teknis)</b><br/>409 LOCAL_STOCK_UNAVAILABLE (shard lain masih ada) |<br/>409 SOLD_OUT (global habis) | 409 USER_LIMIT (kuota)', 1040, 560, 440, 110, **B_ERR)
    pb.edge(ids[7], o_ok, 'Commit Sync', pts=[(1240, 495), (260, 495)], color='#16a34a')
    pb.edge(ids[7], o_dup, 'Key reuse', pts=[(1330, 522), (760, 522)], color='#d97706')
    pb.edge(ids[6], o_rej, 'Stok / Kuota', pts=[(924, 540), (1260, 540)], color='#dc2626')
    pb.note('Scope jujur: 8 SKU baku = 940 unit. Tidak memakai OAuth produksi, edit alamat bebas, atau gateway pembayaran eksternal.')


def p03_docker_networks(pb: PageBuilder):
    pb.title(
        '03 | Docker Containerization, Resource Envelope (6.25 GiB) & 11 Isolated Networks',
        'Project namespace teduh-multisite: default 31 containers, 15 scoped volumes, 11 networks. One Windows 11 / Docker Desktop WSL2 host; Docker Engine reports 16 CPUs / 3.732 GiB RAM.'
    )
    pb.box('<b>global ingress + site ingress</b>: 127.0.0.1:8080 → global-router nginx:1.28-alpine (96 MiB, HTTP :80) · WAF UA/SQLi/XSS/405 · 12 Honeypot · X-Forwarded-For $remote_addr<br/>ingress-j/s: nginx:1.28-alpine (2 × 96 MiB) · real-IP 3 rate zones checkout/login/API (10/5/50 r/s defaults, 429) · local HTML · /api and /assets routing', 40, 96, 1440, 62, **B_CTRL)
    pb.box('<b>SITE_J SITE NETWORKS &amp; CONTAINERS (14 Kontainer)</b>', 40, 178, 700, 520, **Z_J)
    pb.box('<b>SITE_S SITE NETWORKS &amp; CONTAINERS (14 Kontainer)</b>', 780, 178, 700, 520, **Z_S)

    pb.box('<b>j-app</b>: backend-j ×2 default (384 MiB ea; 2–4/site)<br/>redis:7-alpine session 64 MiB AOF · redis:7-alpine Sentinel 32 MiB (quorum 2/3)<br/>redis:7-alpine Cache 64 MiB tmpfs · maxmemory 48MB · allkeys-lru · requirepass', 68, 224, 644, 96, **B_APP)
    pb.box('<b>j-assets</b>: edge-j nginx:1.28-alpine (64 MiB · cache 100 MiB LRU · TTL 5m · proxy_cache_lock · Express fallback)<br/>minio-j teduh-minio:local (256 MiB · 28 SHA-256 assets + data volume)', 68, 342, 644, 96, **B_CDN)
    pb.box('<b>j-data</b>: teduh-pgpool:4.6-alpine (Pgpool-II 4.6), 3 × 128 MiB · 64 children · max_pool=2<br/>postgres:16-alpine (PG16): 3 × 448 MiB · shared_buffers=128MB · max_connections=150<br/>wal_keep_size=256MB · SyncRep FIRST 1 · .fenced refuses startup (exit 78)', 68, 460, 644, 118, **B_PG_PRI)
    pb.box('<b>xsite-db | xsite-session | xsite-assets</b><br/>Cross-site bridges strictly for WAL sync, Redis repl, &amp; MinIO fallback', 68, 600, 644, 72, **B_PG_SYNC)

    pb.box('<b>s-app</b>: backend-s ×2 default (384 MiB ea; 2–4/site)<br/>redis:7-alpine session 64 MiB AOF · redis:7-alpine Sentinel 32 MiB (quorum 2/3)<br/>redis:7-alpine Cache 64 MiB tmpfs · maxmemory 48MB · allkeys-lru · requirepass', 808, 224, 644, 96, **B_APP)
    pb.box('<b>s-assets</b>: edge-s nginx:1.28-alpine (64 MiB · cache 100 MiB LRU · TTL 5m · proxy_cache_lock · Express fallback)<br/>minio-s teduh-minio:local (256 MiB · 28 SHA-256 assets + data volume)', 808, 342, 644, 96, **B_CDN)
    pb.box('<b>s-data</b>: teduh-pgpool:4.6-alpine (Pgpool-II 4.6), 3 × 128 MiB · 64 children · max_pool=2<br/>postgres:16-alpine (PG16): 3 × 448 MiB · shared_buffers=128MB · max_connections=150<br/>wal_keep_size=256MB · SyncRep FIRST 1 · .fenced refuses startup (exit 78)', 808, 460, 644, 118, **B_PG_PRI)
    pb.box('<b>recovery-net</b> (Cross-Zone Management Link)<br/>Allows pg_dump, pg_basebackup, WAL archival, PCP attach/detach, Sentinel-r', 808, 600, 644, 72, **B_CTRL)

    pb.box('<b>Recovery / Control Containers</b><br/>recovery-backup (128 MiB) · redis-sentinel-r (32 MiB) · global-router (96 MiB)<br/>asset-admin runs on demand', 40, 720, 1440, 78, **B_CTRL)
    _runtime_resource_note(pb, y=818, h=100, fsize=9)


def p04_sharding_pgpool(pb: PageBuilder):
    pb.title(
        '04 | Database Sharding, Pgpool-II Read/Write Split & Cross-Site Synchronous Replication',
        'No global write-primary: 4,096 virtual buckets + Compose defaults per backend (writer=10, key=8, catalog=6).'
    )
    be = pb.box('<b>Stateless Express Router (multisite-shard-router.js)</b><br/>4,096 bucket: buyer_id × 37 and SHA-256(UUID) mappings<br/>Per shard pools: <b>writer=10</b>, <b>key=8</b>, <b>catalog=6</b> (Compose env defaults)', 320, 96, 880, 84, **B_APP)

    pa = pb.box('<b>pool-a-{j,s}</b> (Pgpool-II 4.6.1)<br/>dynamic children=64, max_pool=2<br/>writer->Pri | catalog->Standby', 70, 250, 410, 80, **B_APP)
    pb_b = pb.box('<b>pool-b-{j,s}</b> (Pgpool-II 4.6.1)<br/>dynamic children=64, max_pool=2<br/>writer->Pri | catalog->Standby', 555, 250, 410, 80, **B_APP)
    pc = pb.box('<b>pool-c-{j,s}</b> (Pgpool-II 4.6.1)<br/>dynamic children=64, max_pool=2<br/>writer->Pri | catalog->Standby', 1040, 250, 410, 80, **B_APP)

    pb.edge(be, pa, 'Buckets 0..1365', color='#16a34a')
    pb.edge(be, pb_b, 'Buckets 1366..2730', color='#16a34a')
    pb.edge(be, pc, 'Buckets 2731..4095', color='#16a34a')

    sga = pb.box('<b>SHARD A</b> (Seq: 1e12 + 1..)<br/><b>Primary: pg-a-j (Site J)</b><br/>Standby Sync: pg-a-s (Site S)<br/>Stok disjoin: SKU1=67, SKU2=17..', 70, 400, 410, 128, **B_PG_PRI)
    sgb = pb.box('<b>SHARD B</b> (Seq: 2e12 + 1..)<br/><b>Primary: pg-b-s (Site S)</b><br/>Standby Sync: pg-b-j (Site J)<br/>Stok disjoin: SKU1=67, SKU2=17..', 555, 400, 410, 128, **B_PG_PRI)
    sgc = pb.box('<b>SHARD C</b> (Seq: 3e12 + 1..)<br/><b>Primary: pg-c-j (Site J)</b><br/>Standby Sync: pg-c-s (Site S)<br/>Stok disjoin: SKU1=66, SKU2=16..', 1040, 400, 410, 128, **B_PG_PRI)

    pb.edge(pa, sga, 'teduh-writer->pg-a-j | teduh-catalog->pg-a-s', color='#16a34a')
    pb.edge(pb_b, sgb, 'teduh-writer->pg-b-s | teduh-catalog->pg-b-j', color='#16a34a')
    pb.edge(pc, sgc, 'teduh-writer->pg-c-j | teduh-catalog->pg-c-s', color='#16a34a')

    note_rw = pb.box('<b>Pencegahan Bottleneck &amp; Scaling Limit (C3, C9 Cand 3b, F2):</b><br/>1) Read replica hanya meringankan GET /api/products (terbukti 15/15 kueri via inet_server_addr() ke standby).<br/>2) Menambah backend 2+2 -> 3+3 pada saturasi tulis menurunkan confirmed order -9.2% karena row lock &amp; WAL antre di primary.<br/>3) Di skala 1M user (Z2), pola 3xN pool per backend tidak bisa diekstrapolasi mentah melewati batas 64 dynamic children Pgpool tanpa proxy layer baru (Proposed).', 70, 590, 1380, 130, **B_CTRL)
    pb.edge(sga, note_rw, '', color='#64748b', dashed=True)
    pb.edge(sgb, note_rw, '', color='#64748b', dashed=True)
    pb.edge(sgc, note_rw, '', color='#64748b', dashed=True)


def p05_checkout_idempotency(pb: PageBuilder):
    pb.title(
        '05 | Atomic Multi-Item Checkout & Partitioned Global Idempotency (Cand 4a)',
        'Zero central registry on hot path: raw UUID key ownership partitioned independently via SHA-256 mod 4096.'
    )
    req = pb.box('<b>POST /api/flashsale/checkout</b><br/>Session cookie -> buyer_id + cart (1-8 SKUs) + payment_method + raw UUID Idempotency-Key<br/>Canonical payload SHA-256 hash dihitung deterministik', 380, 92, 760, 72, **B_APP)
    rte = pb.box('<b>Pemetaan Kepemilikan Ganda</b><br/>buyerOwner = manifest.buyerBuckets[(buyer_id*37)%4096]<br/>keyOwner = manifest.keyBuckets[uint32_be(sha256(uuid))%4096]', 380, 198, 760, 68, **B_CTRL)
    pb.edge(req, rte, '1. Validasi sesi &amp; route', color='#2563eb')

    same = pb.box('<b>Jalur Same-Shard (keyOwner == buyerOwner)</b><br/>Gabung 1 ACID TX pada writerPools (max=6)<br/>Menghemat 1 RPC lintas shard; semantik 409 identik', 90, 312, 580, 82, **B_PG_PRI)
    cross = pb.box('<b>Jalur Cross-Shard (keyOwner != buyerOwner)</b><br/>Pre-reserve key di keyOwner via <b>keyPools terpisah (max=4)</b>:<br/>INSERT shard_tx.key_bindings ON CONFLICT DO UPDATE (Cand 4a 1-RTT CTE SQL)', 840, 312, 610, 82, **B_PG_PRI)
    pb.edge(rte, same, 'Jika shard sama (~33%)', color='#16a34a')
    pb.edge(rte, cross, 'Jika shard berbeda (~67%)', color='#2563eb')

    c_conf = pb.box('<b>Konflik Key Global</b><br/>key dipakai buyer/payload beda?<br/>-> <b>409 IDEMPOTENCY_CONFLICT</b>', 1080, 444, 370, 70, **B_ERR)
    pb.edge(cross, c_conf, 'Hash / buyer beda', color='#dc2626')

    tx = pb.box('<b>Buyer-Owner Local ACID Transaction (pg-&lt;buyerOwner&gt; Primary)</b><br/>BEGIN -> Cek fence &amp; epoch -> pg_advisory_xact_lock -> Lock products ORDER BY id ASC FOR UPDATE -> Cek window &amp; stok disjoin &amp; kuota O(1) -> Update stok/quota + Insert orders (10^12 seq + receipt UUID) &amp; order_items + finalise key_bindings', 140, 450, 840, 118, **B_PG_PRI)
    pb.edge(same, tx, 'Single TX', color='#16a34a')
    pb.edge(cross, tx, 'Binding RESERVED', color='#16a34a')

    c_rej = pb.box('<b>409 LOCAL_STOCK_UNAVAILABLE / SOLD_OUT / USER_LIMIT</b><br/>Rollback atomik penuh (multi-item tidak terpotong parsial)', 90, 624, 590, 72, **B_ERR)
    c_ok = pb.box('<b>COMMIT (PROTECTED Sync Remote Flush | DEGRADED Local)</b><br/>Sukses -> <b>201 CREATED</b>; Retry key sama -> <b>200 DUPLICATE</b> (setelah durability_barrier WAL); Putus saat commit -> <b>503 CHECKOUT_IN_DOUBT</b>', 740, 624, 710, 72, **B_PG_PRI)
    pb.edge(tx, c_rej, 'Stok / Kuota Kurang', color='#dc2626')
    pb.edge(tx, c_ok, 'Valid &amp; Stok Cukup', color='#16a34a')


def p06_escrow_redistribution(pb: PageBuilder):
    pb.title(
        '06 | Disjoint Inventory Escrow Rights & Two-Phase Stock Redistribution',
        'Global supply invariant: Supply = Sum(Spendable Rights) + Sum(Committed Sold) + Sum(Verified In-Flight Debits).'
    )
    inv = pb.box('<b>Pasokan Baku Flash Sale (940 Unit Terpartisi Disjoin Antar Shard A, B, C)</b><br/>Contoh SKU 1 (200 unit -> A:67, B:67, C:66) | SKU 2 (50 unit -> A:17, B:17, C:16) | SKU 6 (40 unit -> A:14, B:13, C:13)', 120, 96, 1280, 68, **B_CTRL)
    sa = pb.box('<b>Shard A Rights</b><br/>Stok SKU X = 0 (habis lokal)', 120, 224, 340, 84, **B_ERR)
    sb = pb.box('<b>Shard B Rights</b><br/>Stok SKU X = 12 (masih tersedia)', 590, 224, 340, 84, **B_PG_PRI)
    sc = pb.box('<b>Shard C Rights</b><br/>Stok SKU X = 8 (masih tersedia)', 1060, 224, 340, 84, **B_PG_PRI)
    pb.edge(inv, sa, 'Hak A', color='#64748b')
    pb.edge(inv, sb, 'Hak B', color='#16a34a')
    pb.edge(inv, sc, 'Hak C', color='#16a34a')

    loc = pb.box('<b>Respons Jujur Skew (C4 &amp; R2): 409 LOCAL_STOCK_UNAVAILABLE</b><br/>Pembeli Shard A ditolak 409 LOCAL_STOCK_UNAVAILABLE<br/>(bukan palsu SOLD_OUT karena B &amp; C masih punya hak)', 120, 360, 450, 84, **B_CTRL)
    pb.edge(sa, loc, 'Checkout pada Shard A habis lokal', color='#dc2626')

    reb = pb.box('<b>Protokol Transfer Hak Dua Fase Asinkron: rebalanceSkewedStock() / shard_tx.transfers</b><br/>1.Catat Intent UUID -> 2.Transaksi Donor (Shard B): debit stok + record outbound -> 3.Verifikasi Debit -> 4.Transaksi Penerima (Shard A): credit stok + record inbound (idempoten) -> 5.Tandai Intent Complete', 120, 500, 1280, 118, **B_PG_PRI)
    pb.edge(sb, reb, 'Donor debit aman (tanpa 2PC checkout)', color='#16a34a', rel_x=0.32)
    pb.edge(loc, reb, 'Pemicu rebalance skew (C9/R2 verified: memulihkan 409 -> 201 CREATED)', color='#2563eb')

    aud = pb.box('<b>Audit Konservasi Global (/api/stats):</b> zero negative_stock, zero stock_mismatches, zero transfer_violations.<br/>Hanya hak spendable yang boleh ditransfer; stok terjual (committed) tidak pernah dipindah.', 120, 670, 1280, 68, **B_APP)
    pb.edge(reb, aud, 'Verifikasi SQL lintas shard', color='#16a34a')


def p07_backend_autoscaling(pb: PageBuilder):
    pb.title(
        '07 | Stateless Backend Autoscaling, Nginx Dynamic Resolver & Shared Redis Sessions',
        'Autoscaling daemon is running; live check 2026-12-01: baseline is 2+2 backends / 3 shards; DB and backend control loops tick every 5 seconds.'
    )
    cl = pb.box('<b>Klien / Browser / k6 -> global-router -> ingress-{j,s}</b><br/>Upstream Nginx: <b>server backend-{j,s}:3000 resolve</b> (Docker DNS valid=5s, max_fails=1, fail_timeout=5s)', 280, 96, 960, 68, **B_APP)
    b1 = pb.box('<b>backend-j-1 (384 MiB)</b><br/>Stateless Express', 160, 232, 260, 74, **B_APP)
    b2 = pb.box('<b>backend-j-2 (384 MiB)</b><br/>Stateless Express', 490, 232, 260, 74, **B_APP)
    b3 = pb.box('<b>backend-j-3 (384 MiB)</b><br/>Within 2–4/site limit', 820, 232, 290, 74, **B_PG_PRI)
    pb.edge(cl, b1, 'RR', color='#2563eb')
    pb.edge(cl, b2, 'RR', color='#2563eb')
    pb.edge(cl, b3, 'Otomatis masuk RR pasca scale', color='#16a34a', dashed=True)

    rs = pb.box('<b>Shared Session Layer (Redis + 3 Sentinel Quorum 2/3, Master: teduh-sessions)</b><br/>Cookie flash_demo dikenali di backend-j-1/2/3 maupun lintas situs backend-s-1/2; C5 failover terukur 6,528 ms', 220, 382, 1080, 82, **B_APP)
    pb.edge(b1, rs, 'Validasi Sesi', color='#2563eb')
    pb.edge(b2, rs, 'Validasi Sesi', color='#2563eb')
    pb.edge(b3, rs, 'Sesi Utuh Tanpa Re-login', color='#16a34a')

    bs = pb.box('<b>Active Controller: db-scaler.cjs daemon (tick 5s)</b><br/>Live check 2026-12-01: running; runtime baseline is 3 DB shards and 2 backends/site.<br/>Controls DB SCALE_OUT/IN (2–4 shards) and Backend SCALE_BACKEND_OUT/IN (2–4/site); backend-scaler.cjs helper; adminHeaders(ctx).', 180, 520, 1160, 90, **B_CTRL)
    pb.edge(bs, b3, 'Scale-out / Drain Scale-in (2–4/site)', pts=[(1370, 565), (1370, 269)], color='#d97706')

    emp = pb.box('<b>Batas Terukur (C8.6 vs C9 Cand 3b):</b> Pada beban CPU-bound (40c catalog/CPU): 2+2 -> 3+3 backend menaikkan RPS <b>+81.1%</b>. Sebaliknya pada saturasi DB 1,000 VU, 2+2 -> 3+3 menurunkan confirmed orders <b>-9.2%</b> (5,900 -> 5,357) akibat antrean lock/WAL -> wajib DB sharding.', 180, 650, 1160, 84, **B_PG_SYNC)
    pb.edge(bs, emp, '', color='#64748b', dashed=True)


def p08_db_elasticity_migration(pb: PageBuilder):
    pb.title(
        '08 | Autonomous Database Elasticity (db-scaler.cjs Daemon) & Crash-Safe Live Migration',
        'Demonstrated configurable lifecycle 3 -> 4(d) -> 3 -> 2(a,b) -> 3(a,b,e), plus continuous daemon 3 -> 4(d) -> 3 under live 250-VU load.'
    )
    obs = pb.box('<b>1. Observe (Multi-Signal, Poll 5s)</b><br/>CPU PostgreSQL, active/total conns, lockWaits, orders/s,<br/>probe SQL latency, skewRatio, host RAM, DR status', 50, 106, 440, 96, **B_CTRL)
    dec = pb.box('<b>2. Decide &amp; Negative Gates</b><br/>Butuh &gt;=2 sinyal PG berkelanjutan.<br/>Tolak <b>CPU_ONLY</b>, <b>BACKEND_SATURATION</b>,<br/>cooldown, <b>DR_ACTIVE_OR_UNPROTECTED</b>, batas RAM', 540, 106, 440, 96, **B_CTRL)
    exe = pb.box('<b>3. Policy Defaults vs Demo Range</b><br/>Default runtime stack.cjs: floor = <b>3</b> (N=3 -&gt; 4 -&gt; 3).<br/>Demo terkonfigurasi C8.4: min=2 -&gt; uji 3-&gt;4-&gt;3-&gt;2-&gt;3.<br/>Shared lock: <b>topology.lock</b>', 1030, 106, 440, 96, **B_CTRL)
    pb.edge(obs, dec, 'Metrik multi-shard', color='#d97706')
    pb.edge(dec, exe, 'SCALE_OUT / SCALE_IN', color='#d97706')

    mig = pb.box('<b>Transaksi State Machine live-migration.cjs (Terbukti Crash-Resumable di C8.5 &amp; R4)</b><br/>planned -&gt; sync_init -&gt; draining -&gt; fenced (tolak 503 SHARD_MIGRATING) -&gt; copied (buyer+quota+orders+key_bindings) -&gt; verified (digest SHA-256) -&gt; activated -&gt; published (versioned manifest) -&gt; finalized', 80, 260, 1360, 92, **B_PG_PRI)
    pb.edge(exe, mig, 'Eksekusi atomik', color='#16a34a')

    s_a = pb.box('Shard A (Pri J / Sync S)<br/>Tetap aktif', 100, 415, 290, 68, **B_PG_PRI)
    s_b = pb.box('Shard B (Pri S / Sync J)<br/>Tetap aktif', 440, 415, 290, 68, **B_PG_PRI)
    s_c = pb.box('Shard C (Default aktif;<br/>retired aman pd C8.4 ke N=2)', 780, 415, 290, 68, **B_PG_SYNC)
    s_d = pb.box('<b>Shard D (Dinamis Scale-Out)</b><br/>Terima bucket migrasi &amp; transfer stok<br/>R1/C8.3: memproses order live!', 1120, 415, 310, 68, **B_PG_PRI)
    pb.edge(mig, s_d, 'Provision + Migrate + Transfer', color='#16a34a')
    pb.edge(mig, s_c, 'Retire/Drain aman (volume tetap disisakan)', color='#475569', dashed=True)

    res = pb.box('<b>Hasil Terverifikasi R1 &amp; C8.1-C8.6:</b> Daemon otonom live 250-VU otomatis memicu N=3 -&gt; N=4(d), memproses 7 pesanan baru langsung di Shard D, lalu scale-in N=4 -&gt; N=3 saat idle (auditOk=true). Eksperimen R1 terkontrol N=2/3/4 membuktikan penurunan p95 (3,330 -> 2,813 ms inc) sekaligus saturasi shared-SSD host (fsync 3.11 -> 4.68 ms/commit).', 80, 540, 1360, 108, **B_APP)
    pb.edge(s_d, res, '', color='#16a34a', dashed=True)


def p09_drp_backup_wal(pb: PageBuilder):
    pb.title(
        '09 | Disaster Recovery Plan (P1 Blueprint) & Multi-Layer Backup / WAL Zone',
        'Proposed SLA: 99.9% monthly (43.2m budget) | Event Targets: RTO <= 300s, RPO <= 60s, 0 lost PROTECTED ACKs.'
    )
    prim = pb.box('<b>Active Shards A, B, C Primaries</b><br/>pg-a-j, pg-b-s, pg-c-j<br/>archive_mode=on, wal_log_hints=on', 80, 110, 410, 96, **B_PG_PRI)
    minios = pb.box('<b>Dual MinIO Origins</b><br/>minio-j &amp; minio-s (28 objects each)<br/>asset-manifest.sha256', 560, 110, 400, 96, **B_CDN)
    ctrl_m = pb.box('<b>Control State &amp; Sentinel</b><br/>topology-manifest.json (epoch)<br/>ha-journal.jsonl, transfer intents', 1030, 110, 410, 96, **B_CTRL)

    rz = pb.box('<b>LOGICAL RECOVERY ZONE: recovery-backup (128m) + backup-manager.cjs</b>', 80, 295, 1360, 280, **Z_R)
    wal = pb.box('<b>Continuous WAL Archive</b><br/>/recovery-wal/&lt;shard&gt;/<br/>WAL segment kontinu + timeline switch<br/>Syarat 0 acked loss &amp; RPO &lt;= 60s', 120, 345, 380, 120, **B_CTRL)
    sched = pb.box('<b>Scheduled Logical Dumps</b><br/>recovery-backup-loop.sh (30s)<br/>pg_dump -Fc -&gt; /recovery/scheduled/<br/>Retention=4 + pg_restore --list + SHA-256', 560, 345, 390, 120, **B_CTRL)
    cuts = pb.box('<b>Compatible Physical+Logical Cuts</b><br/>backup-manager.cjs create<br/>pg_basebackup (base.tar.gz + pg_wal.tar.gz)<br/>+ logical.dump + asset-admin MinIO snapshots', 1010, 345, 390, 120, **B_CTRL)
    pb.edge(prim, wal, 'archive_command kontinu', color='#16a34a', rel_x=-0.2)
    pb.edge(prim, sched, '30s dynamic dump loop', pts=[(320, 250), (650, 250)], color='#d97706')
    pb.edge(prim, cuts, 'Global compatible cut', pts=[(440, 232), (1120, 232)], color='#2563eb', rel_x=-0.15)
    pb.edge(minios, cuts, 'Snapshot aset', pts=[(840, 260), (1190, 260)], color='#059669')

    warn = pb.box('<b>Penting (Evaluasi Akademik Z3/P4):</b> Checksum SHA-256 &amp; pg_restore --list memverifikasi integritas arsip di disk, namun <b>belum membuktikan</b> kelayakan restore penuh sampai benar-benar di-restore ke volume bersih dan diuji replay WAL + transaksi SQL (diuji di DR-S09 &amp; R4-SCHED-RESTORE). Batasan lokal: zona recovery di SSD host yang sama.', 80, 620, 1360, 108, **B_ERR)
    pb.edge(rz, warn, 'Uji Pemulihan Aktual Di P4', color='#dc2626')


def p10_site_failover_fencing(pb: PageBuilder):
    pb.title(
        '10 | Whole-Site Outage State Machine: Fencing (exit 78), Promotion, Failback & Reprotection',
        'Tested symmetrically in Site J (43.6s/48.5s RTO) and Site S (37.4s/46.1s RTO) outages plus 37-endpoint network isolation (63s).'
    )
    st1 = pb.box('<b>1. PROTECTED</b><br/>A, B, C: primary + sync standby (FIRST 1)<br/>0s RPO single-fault guarantee', 60, 120, 320, 96, **B_PG_PRI)
    st2 = pb.box('<b>2. FENCING / UNKNOWN</b><br/>Site J outage / net-isolate (37 net edges)<br/>Acquire topology.lock; stop old nodes;<br/>Write <b>.fenced</b> flag (refuse boot <b>exit 78</b>)', 440, 120, 420, 96, **B_ERR)
    st3 = pb.box('<b>3. DEGRADED</b><br/>Promote surviving Site Sn standbys (pg-a-s, pg-c-s);<br/>Keep pg-b-s writable; clear sync requirement;<br/>Detach failed nodes in Pgpool; route global-&gt;ingress-s', 920, 120, 540, 96, **B_CTRL)
    pb.edge(st1, st2, 'Fault detected', color='#dc2626')
    pb.edge(st2, st3, 'Fence proven', color='#d97706')

    st4 = pb.box('<b>4. REPROTECTING (Failback pg_rewind)</b><br/>Old primary dilarang tulis (DR-S06 exit 78).<br/>Jalankan pg_rewind / basebackup dari primary baru,<br/>Clear .fenced, start ulang sebagai standby &amp; catch-up WAL', 440, 310, 620, 106, **B_APP)
    pb.edge(st3, st4, 'Situs Site J pulih &amp; siap gabung', color='#2563eb')

    st5 = pb.box('<b>5. PROTECTED Restored</b><br/>Re-enable synchronous_standby_names FIRST 1;<br/>pcp_attach_node pada Pgpool-{a,b,c}-{j,s};<br/>Opsional planned switchover kembalikan home primary', 440, 485, 620, 100, **B_PG_PRI)
    pb.edge(st4, st5, 'streaming|sync verified', color='#16a34a')

    redis_box = pb.box('<b>Redis Session HA</b><br/>Sentinel quorum 2/3<br/>Promote replica (~6.5s)<br/>Sesi user bertahan', 60, 310, 310, 106, **B_APP)
    cdn_box = pb.box('<b>CDN &amp; Scale Guard</b><br/>ingress-s -&gt; edge-s/minio-s<br/>db-scaler memblokir scale<br/>(DR_ACTIVE_OR_UNPROTECTED)', 1130, 310, 330, 106, **B_CDN)
    pb.edge(st2, redis_box, 'Quorum j/s/r', color='#2563eb')
    pb.edge(st3, cdn_box, 'Surviving CDN', color='#059669')


def p11_full_destructive_recovery(pb: PageBuilder):
    pb.title(
        '11 | Full Dual-Site Destruction Reconstruction (V2 Strict Pre-Replay Audit) vs DR-S07 Negative Control',
        'All Site J & Site S volumes destroyed inside teduh-ms-r4 -> reconstructed in 175.1s & 183.8s (<= 300s SLA), 0 lost ACKs.'
    )
    loss = pb.box('<b>Bencana Total Kedua Situs (T0)</b><br/>Stop &amp; rm -f SEMUA 27 kontainer + 14 volume di Site J &amp; Site S<br/>(DB A/B/C, MinIO, Edge Cache, Redis Session/Sentinel/Cache, Ingress)<br/>Hanya Recovery Zone &amp; Manifest yang dipertahankan!', 140, 100, 1240, 88, **B_ERR)

    r1 = pb.box('<b>Fase 1: Infrastruktur Sesi &amp; CDN</b><br/>Up redis-session/sentinel/cache + minio-{j,s} + edge-{j,s}<br/><b>asset-admin restore</b> -&gt; 28 aset SHA-256 terverifikasi (53.3s / 64.5s)', 70, 240, 440, 110, **B_CDN)
    r2 = pb.box('<b>Fase 2: Rekonstruksi DB + WAL Replay</b><br/>restoreShardsFromCut(walReplay=true):<br/>Unpack base.tar.gz + replay /recovery-wal -&gt; Sync Standby (155.3s / 166.2s)', 550, 240, 440, 110, **B_PG_PRI)
    r3 = pb.box('<b>Fase 3: App &amp; Audit Pra-Replay</b><br/>Up backend, ingress, router (175.1s / 183.8s)<br/><b>Pre-Replay Strict Check</b> -&gt; 200 DUP &amp; 201 live', 990, 240, 385, 110, **B_APP)
    pb.edge(loss, r1, 'Step 1', color='#dc2626')
    pb.edge(r1, r2, 'Step 2', color='#2563eb')
    pb.edge(r2, r3, 'Step 3', color='#16a34a')

    pos = pb.box('<b>Kontrol Positif V2 (Strict Pre-Replay Snapshot + WAL Replay):</b><br/>• DR-S09: <b>262s RTO</b>, 9/9 post-cut ACK pulih (0 hilang)<br/>• R4-FULL-1 (V2): <b>175.13s RTO</b>, <b>2,613</b> orders (<b>2,543 pre-cut + 70 WAL full-snapshot verified</b>, 0 lost, bound 17.02s)<br/>• R4-FULL-2 (V2): <b>183.76s RTO</b>, <b>3,107</b> orders (<b>3,037 pre-cut + 70 WAL full-snapshot verified</b>, 0 lost, bound 11.79s)', 70, 415, 760, 148, **B_PG_PRI)
    neg = pb.box('<b>Kontrol Negatif Wajib (DR-S07 Cut-Only Tanpa WAL):</b><br/>• Hancurkan kedua salinan shard A &amp; restore <b>walReplay: false</b><br/>• RTO=85s, namun pesanan pasca-cut hilang -> <b>RPO = 117s &gt; 60s (FAIL)</b><br/>• Membuktikan arsip WAL kontinu wajib ada untuk memenuhi RPO &lt;= 60s', 865, 415, 510, 148, **B_ERR)
    pb.edge(r3, pos, 'RTO &lt;=300s &amp; 0 Acked Loss', color='#16a34a')
    pb.edge(loss, neg, 'Tanpa WAL (DR-S07)', pts=[(1465, 144), (1465, 488)], color='#dc2626', dashed=True)

    pb.note('V1/V2 Fix Audit: Cacat verifikator Q3/Z3 lama (preCutOrdersVerified: 0 &amp; rpoSeconds: 0 hardcoded) telah diperbaiki; seluruh 2,543 &amp; 3,037 pre-cut HTTP ACKs diekspor NDJSON + diaudit sebelum replay.')


def p12_cdn_minio_delivery(pb: PageBuilder):
    pb.title(
        '12 | Dual-Origin MinIO Object Storage & Nginx CDN Edge Asset Delivery (P5 / C6)',
        'API backends return metadata URLs only; browsers fetch static WebP & hashed JS/CSS bytes directly via Nginx CDN Edges.'
    )
    adm = pb.box('<b>asset-admin (mc CLI + SHA-256 Check)</b><br/>Upload 28 aset &amp; verifikasi frontend/asset-manifest.sha256<br/>Simpan snapshot pemulihan ke recovery zone', 80, 110, 390, 92, **B_CTRL)
    mj = pb.box('<b>minio-j</b> (Origin Site J, 256m)<br/>Bucket: assets/ (28 SHA-256 files)', 120, 300, 270, 76, **B_CDN)
    ms = pb.box('<b>minio-s</b> (Origin Site S, 256m)<br/>Bucket: assets/ (28 SHA-256 files)', 120, 450, 270, 76, **B_CDN)
    pb.edge(adm, mj, 'Dual verified upload J', color='#d97706')
    pb.edge(adm, ms, 'Dual verified upload S', pts=[(80, 156), (62, 156), (62, 488)], color='#d97706')

    ej = pb.box('<b>edge-j</b> (Nginx Cache Site J, 64m)<br/>proxy_cache cdn_cache 100m LRU, TTL 5m<br/>MISS / HIT / EXPIRED / STALE + proxy_cache_lock', 535, 290, 355, 88, **B_CDN)
    es = pb.box('<b>edge-s</b> (Nginx Cache Site S, 64m)<br/>proxy_cache cdn_cache 100m LRU, TTL 5m<br/>X-Edge-Site: site-s, X-Cache-Status', 535, 444, 355, 88, **B_CDN)

    pb.edge(ej, mj, 'primary (J)', pts=[(535, 322), (390, 322)], color='#059669')
    pb.edge(es, ms, 'primary (S)', pts=[(535, 502), (390, 502)], color='#059669')
    pb.edge(ej, ms, 'backup -> S', pts=[(535, 354), (435, 354), (435, 470)], color='#64748b', dashed=True)
    pb.edge(es, mj, 'backup -> J', pts=[(535, 466), (485, 466), (485, 344)], color='#64748b', dashed=True)

    ij = pb.box('<b>ingress-j</b> (96m)<br/>/assets/ -&gt; local_edges (ej / backup es)<br/>/api/products -&gt; backend-j (URLs saja)', 990, 290, 300, 88, **B_APP)
    is_ = pb.box('<b>ingress-s</b> (96m)<br/>/assets/ -&gt; local_edges (es / backup ej)<br/>/api/products -&gt; backend-s (URLs saja)', 990, 444, 300, 88, **B_APP)
    pb.edge(ij, ej, 'primary J', color='#059669')
    pb.edge(is_, es, 'primary S', color='#059669')
    pb.edge(ij, es, 'peer edge -> S', pts=[(1140, 398), (710, 398)], color='#2563eb', dashed=True)
    pb.edge(is_, ej, 'peer edge -> J', pts=[(1110, 422), (740, 422)], color='#2563eb', dashed=True)

    br = pb.box('<b>Browser / Pelanggan (via global-router :8080)</b><br/>1) GET /api/products -&gt; dapat JSON + link /assets/product-images/*.webp<br/>2) GET /assets/... -&gt; dilayani Nginx CDN tanpa membebani PostgreSQL!<br/>Uji C6 &amp; R3: 1,000 VU CDN-only = <b>1,349.43 req/s</b> (34,483 reqs, p95=902.05 ms, 0% err) | LRU eviksi 76-&gt;36 file', 535, 110, 915, 108, **B_APP)
    fb = pb.box('<b>Emergency Fallback (@asset_backend_fallback):</b> Jika ke-2 edge mati (502/503/504), ingress meneruskan ke Express /frontend.', 535, 600, 915, 60, **B_CTRL)
    pb.edge(br, ij, 'GET /assets/* via Site J', color='#2563eb')
    pb.edge(br, is_, 'GET /assets/* via Site S', pts=[(1380, 218), (1380, 488)], color='#2563eb')
    pb.edge(is_, fb, 'Hanya saat edge-j &amp; edge-s down', color='#d97706', dashed=True)


def _draw_core_backbone(pb: PageBuilder, client_title: str, client_sub: str, client_style: dict,
                        ingress_sub: str, express_title: str, express_sub: str,
                        primary_title: str, primary_sub: str,
                        redis_title: str, redis_sub: str,
                        standby_title: str, standby_sub: str,
                        with_volumes: bool = False, client_edge_lbl: str = 'HTTP'):
    """Shared cumulative Data Plane backbone preserved across P1-P5."""
    cli = pb.box(f'<b>{client_title}</b><br/>{client_sub}', 30, 86, 185, 60, **client_style)
    nx = pb.box(f'<b>Nginx Global Router &amp; Ingress</b><br/>{ingress_sub}', 285, 86, 225, 60, **B_APP)
    be = pb.box(f'<b>{express_title}</b><br/>{express_sub}', 590, 86, 230, 60, **B_APP)
    pri = pb.box(f'<b>{primary_title}</b><br/>{primary_sub}', 910, 86, 245, 60, **B_PG_PRI)

    red = pb.box(f'<b>{redis_title}</b><br/>{redis_sub}', 590, 194, 230, 56, **B_PG_PRI)
    stb = pb.box(f'<b>{standby_title}</b><br/>{standby_sub}', 910, 194, 245, 56, **B_PG_PRI)

    pb.edge(cli, nx, client_edge_lbl, color='#475569')
    pb.edge(nx, be, '/api/*', color='#475569')
    pb.edge(be, pri, 'checkout / write', color='#16a34a')
    pb.edge(be, red, 'session', color='#2563eb')
    pb.edge(be, stb, 'catalog read', color='#475569')
    pb.edge(pri, stb, 'Sync WAL', color='#475569')

    if with_volumes:
        vp = pb.box('<b>Volume Primary</b><br/>Data Persisten', 1220, 86, 125, 60, fill='#f3e8ff', stroke='#9333ea', fcolor='#4c1d95')
        vs = pb.box('<b>Volume Standby</b><br/>Data Persisten', 1220, 194, 125, 56, fill='#f3e8ff', stroke='#9333ea', fcolor='#4c1d95')
        pb.edge(pri, vp, 'persist', color='#64748b', dashed=True)
        pb.edge(stb, vs, 'persist', color='#64748b', dashed=True)

    return cli, nx, be, pri, red, stb


def _runtime_resource_note(pb: PageBuilder, y=478, h=76, fsize=8.3):
    pb.box(
        '<b>Host:</b> Windows 11 / Docker Desktop WSL2 / 16 vCPU / Docker VM 3.732 GiB; Docker VHDX on C: Samsung 512 GB NVMe (2 NVMe drives detected). '
        '<b>31 containers; Compose memory caps 6,400 MiB / 6.25 GiB.</b><br/>'
        '<b>Image / RAM per instance:</b> nginx:1.28-alpine router+ingress 96 MiB, edge 64 MiB | teduh-backend:multisite 384 MiB | '
        'teduh-pgpool:4.6-alpine 128 MiB | postgres:16-alpine DB 448 MiB, recovery-backup 128 MiB | redis:7-alpine session/cache 64 MiB, Sentinel 32 MiB | '
        'teduh-minio:local 256 MiB | teduh-mc:local asset-admin on-demand, no mem_limit.',
        28, y, pb.width - 56, h, fill='none', stroke='none', fcolor='#475569', fsize=fsize, align='left',
    )

def p13_ringkas_p1(pb: PageBuilder):
    pb.title(
        'P1 — Planning & Application Setup (Multi-Site Sharding)',
        'Fondasi arsitektur TEDUH: Nginx, Express, Redis 7 + 3 Sentinel, Pgpool-II + PostgreSQL 16, & rencana DRP.'
    )
    _, _, _, _, _, stb = _draw_core_backbone(
        pb,
        'Browser TEDUH', 'Katalog · Keranjang · Checkout', B_APP,
        'HTTP :8080 · Round Robin (J &amp; S)',
        'Express Backend (J &amp; S)', 'API, Afinitas &amp; Transaksi :3000',
        'Pgpool-II + PG16 Primary', '3 Shard Tulis Otoritatif',
        'Redis 7 + 3 Sentinel', 'teduh-sessions · Lintas Situs',
        'Pgpool-II + PG16 Sync Standby', 'Baca Katalog &amp; WAL Sinkron',
        with_volumes=False, client_edge_lbl='HTTP'
    )
    drp = pb.box('<b>Rencana DRP: Backup 30s + Arsip WAL</b><br/>Target RTO &lt;= 300s · RPO &lt;= 60s', 30, 320, 330, 62, fill='#f3e8ff', stroke='#9333ea', fcolor='#4c1d95')
    pb.edge(stb, drp, 'backup plan', pts=[(1032, 351)], color='#64748b', dashed=True)
    _runtime_resource_note(pb, y=478, h=76, fsize=8.3)


def p14_ringkas_p2(pb: PageBuilder):
    pb.title(
        'P2 — Containerization (+ Docker Compose: 31 Kontainer, 11 Jaringan)',
        'Stack P1 dikemas ke dalam kontainer Docker Compose teduh-multisite (WSL2) dengan jaringan terisolasi & volume persisten.'
    )
    _, _, _, _, _, stb = _draw_core_backbone(
        pb,
        'Browser TEDUH', 'Katalog · Keranjang · Checkout', B_APP,
        'Kontainer :8080 (J &amp; S)',
        'Express Backend (J &amp; S)', 'backend-j x2 &amp; backend-s x2 (:3000)',
        'Pgpool-II + PG16 Primary', '3 Shard Tulis Otoritatif',
        'Redis 7 + 3 Sentinel', 'teduh-sessions · Kuorum 2/3',
        'Pgpool-II + PG16 Sync Standby', 'Baca Katalog &amp; WAL Sinkron',
        with_volumes=True, client_edge_lbl='HTTP'
    )
    drp = pb.box('<b>Rencana DRP (dari P1)</b><br/>Backup 30s + Arsip WAL', 30, 315, 290, 58, fill='#f3e8ff', stroke='#9333ea', fcolor='#4c1d95')
    pb.edge(stb, drp, 'backup plan', pts=[(1032, 344)], color='#64748b', dashed=True)

    pb.box('<b>Host Windows 11 / Docker Desktop (WSL2)</b><br/>Docker Engine: 16 vCPU / 3.732 GiB RAM<br/>Single-host boundary; Docker VHDX on C: Samsung NVMe', 30, 405, 290, 72, **B_CTRL)
    pb.box('<b>Jaringan App &amp; Ingress (Docker)</b><br/>global · j-app · s-app', 385, 405, 360, 58, **B_CTRL)
    pb.box('<b>Jaringan DB, Cache &amp; Recovery (Docker)</b><br/>j-data · s-data · recovery-net · xsite-*', 805, 405, 540, 58, **B_CTRL)
    _runtime_resource_note(pb, y=478, h=76, fsize=8.3)


def p15_ringkas_p3(pb: PageBuilder):
    pb.title(
        'P3 — Stress Testing & Autoscaling (+ k6 & Scaler Eksternal)',
        'Stack P1–P2 (Docker teduh-multisite) diuji beban k6; db-scaler daemon mengatur skala DB & backend di luar jalur request.'
    )
    _, _, be, _, _, _ = _draw_core_backbone(
        pb,
        'k6 Load Generator', '10–1,000 VU &amp; Uji Skala 1M', {'fill': '#f3e8ff', 'stroke': '#9333ea', 'fcolor': '#4c1d95'},
        'DNS Resolver 5s Round Robin',
        'Express Backend (2–6 / Situs)', 'Kontainer Docker · Pool Terpisah',
        'Pgpool-II + PG16 (2–4 Shard)', 'Primary Writer per Shard',
        'Redis 7 + 3 Sentinel &amp; Cache', 'Sesi Bersama + Catalog Cache 500ms',
        'Pgpool-II + PG16 Sync Standby', 'Baca Katalog &amp; Fan-out WAL',
        with_volumes=True, client_edge_lbl='workload'
    )
    ctrl = pb.box('<b>Active Host Controller: db-scaler.cjs</b><br/>2–4 shards + 2–4 backends/site · tick 5s<br/>Live check 2026-12-01: running', 385, 315, 355, 62, **B_CTRL)
    mig = pb.box('<b>Live Migration &amp; Docker Compose Scale</b><br/>Scale-Out 3-&gt;4 / Scale-In 4-&gt;3 + Readiness', 810, 315, 375, 62, **B_CTRL)
    pb.edge(ctrl, mig, 'scale decision', color='#d97706')
    pb.edge(mig, be, 'update kontainer', pts=[(997, 282), (865, 282), (865, 134)], color='#64748b', dashed=True)

    pb.box('<b>Fondasi P1–P2 Tetap Aktif</b><br/>Docker teduh-multisite · 11 Jaringan · DRP 30s + WAL', 30, 408, 1315, 52, **B_CTRL)
    _runtime_resource_note(pb, y=478, h=76, fsize=8.3)


def p16_ringkas_p4(pb: PageBuilder):
    pb.title(
        'P4 — Disaster Recovery Test & Restore (+ Eksekusi DR & Audit ACK)',
        'Stack P1–P3 tetap aktif; ditambah kontainer recovery-backup, arsip WAL, fresh volume restore, dan audit ACK.'
    )
    _, _, _, pri, _, _ = _draw_core_backbone(
        pb,
        'k6 Checkout + ACK', 'Rekam Bukti Transaksi', {'fill': '#f3e8ff', 'stroke': '#9333ea', 'fcolor': '#4c1d95'},
        'Reroute Antarsitus (:8080)',
        'Express Backend (J &amp; S)', 'Kontainer Docker · Idempoten',
        'Pgpool-II + PG16 Primary (T0)', 'Tulis Pra-Gangguan',
        'Redis 7 + 3 Sentinel', 'Sesi Terjaga (Kuorum 2/3)',
        'PG16 Sync Standby Promosi', 'Pagar .fenced + pg_rewind',
        with_volumes=True, client_edge_lbl='POST'
    )
    bk = pb.box('<b>recovery-backup (Kontainer 30s)</b><br/>pg_basebackup &amp; pg_dump', 30, 304, 240, 58, **B_CTRL)
    rz = pb.box('<b>Zona Recovery Host</b><br/>Cut SHA-256 &amp; Manifest', 330, 304, 240, 58, **B_CTRL)
    wal = pb.box('<b>Arsip WAL Kontinu</b><br/>/recovery-wal Terisolasi', 630, 304, 240, 58, **B_CTRL)
    rst = pb.box('<b>Fresh Docker Volume Restore</b><br/>Pulih Dual-Site + Standby', 930, 304, 275, 58, **B_PG_PRI)

    ack = pb.box('<b>External ACK Ledger</b><br/>NDJSON Independen di Host', 330, 400, 240, 56, fill='#f3e8ff', stroke='#9333ea', fcolor='#4c1d95')
    rec = pb.box('<b>Pre-Replay Audit &amp; Replay</b><br/>Payload Audit &amp; 200 DUPLICATE', 630, 400, 240, 56, **B_CTRL)
    aud = pb.box('<b>Business Audit</b><br/>0 Oversell · 0 Order Hilang', 930, 400, 275, 56, **B_PG_PRI)

    pb.edge(pri, bk, 'cut periodik', pts=[(1185, 116), (1185, 276), (150, 276)], color='#64748b', dashed=True)
    pb.edge(bk, rz, 'verified cut', color='#d97706')
    pb.edge(rz, wal, 'WAL replay', color='#d97706')
    pb.edge(wal, rst, 'base + WAL restore', color='#475569')
    pb.edge(rst, rec, 'restored state', pts=[(1067, 380), (750, 380)], color='#64748b', dashed=True)
    pb.edge(ack, rec, 'audit pra-replay', color='#475569')
    pb.edge(rec, aud, 'idempotent replay', color='#475569')
    _runtime_resource_note(pb, y=478, h=76, fsize=8.3)


def p17_ringkas_p5(pb: PageBuilder):
    pb.title(
        'P5 — File Management & CDN (+ Nginx Edge, Dual MinIO, & asset-admin)',
        'Seluruh stack P1–P4 tetap utuh untuk /api/*; ditambah CDN Edge & MinIO untuk offload /assets/*.'
    )
    _, nx, be, _, _, _ = _draw_core_backbone(
        pb,
        'Browser TEDUH', 'HTML Shell + URL Aset', B_APP,
        '/api/* -&gt; Express · /assets/* -&gt; Edge',
        'Express Backend (J &amp; S)', 'API + Fallback Aset Darurat',
        'Pgpool-II + PG16 Primary', '3 Shard Tulis Otoritatif',
        'Redis 7 + 3 Sentinel &amp; Cache', 'Sesi Bersama + Catalog Cache',
        'Pgpool-II + PG16 Sync Standby', 'Baca Katalog &amp; WAL Sinkron',
        with_volumes=True, client_edge_lbl='HTTP'
    )
    edge = pb.box('<b>Nginx CDN Edge (edge-j &amp; edge-s)</b><br/>Kontainer Docker · Cache 100m LRU · TTL 5m', 285, 304, 330, 60, **B_ERR)
    min_ = pb.box('<b>Dual-Origin MinIO (Docker J &amp; S)</b><br/>minio-j &amp; minio-s (Backup Origin)', 715, 304, 285, 60, fill='#f3e8ff', stroke='#9333ea', fcolor='#4c1d95')
    ast = pb.box('<b>28 Aset Terverifikasi</b><br/>WebP Produk, Logo, Banner &amp; JS/CSS', 1085, 304, 260, 60, fill='#f3e8ff', stroke='#9333ea', fcolor='#4c1d95')

    adm = pb.box('<b>asset-admin (Kontainer Upload + Verify)</b><br/>Validasi SHA-256 &amp; Snapshot', 285, 400, 330, 56, **B_CTRL)
    cont = pb.box('<b>Komponen P1–P4 Tetap Aktif</b><br/>Docker teduh-multisite · Scaler · DRP 30s + WAL', 715, 400, 630, 56, **B_CTRL)

    pb.edge(nx, edge, '/assets/*', color='#dc2626')
    pb.edge(edge, min_, 'MISS / EXPIRED', color='#dc2626')
    pb.edge(nx, be, 'fallback aset', pts=[(440, 168), (645, 168)], color='#64748b', dashed=True)
    pb.edge(adm, min_, 'upload / sync', pts=[(615, 415), (665, 415), (665, 342)], color='#64748b', dashed=True)
    pb.edge(min_, ast, 'SHA-256 valid', color='#d97706')
    _runtime_resource_note(pb, y=478, h=76, fsize=8.3)


def main():
    mxfile = ET.Element('mxfile', {'host': 'Electron', 'modified': '2026-12-01T13:30:00.000Z', 'agent': 'TEDUH Z4 Builder', 'version': '24.7.17', 'type': 'device'})
    pages = [
        ('z4_p01', '01_Arsitektur_Master_Lengkap', p01_master),
        ('z4_p02', '02_Proses_Bisnis_Pengguna', p02_business_process),
        ('z4_p03', '03_Container_Docker_dan_Jaringan', p03_docker_networks),
        ('z4_p04', '04_Sharding_Replikasi_Pgpool', p04_sharding_pgpool),
        ('z4_p05', '05_Transaksi_Checkout_Idempotensi', p05_checkout_idempotency),
        ('z4_p06', '06_Escrow_Stok_dan_Redistribusi', p06_escrow_redistribution),
        ('z4_p07', '07_Autoscaling_Backend_Stateless', p07_backend_autoscaling),
        ('z4_p08', '08_Elastisitas_Database_dan_Migrasi', p08_db_elasticity_migration),
        ('z4_p09', '09_Arsitektur_DRP_Backup_WAL', p09_drp_backup_wal),
        ('z4_p10', '10_Kegagalan_Situs_Fencing_Failback', p10_site_failover_fencing),
        ('z4_p11', '11_Pemulihan_Total_Dual_Site', p11_full_destructive_recovery),
        ('z4_p12', '12_CDN_MinIO_Upload_dan_Delivery', p12_cdn_minio_delivery),
        ('z4_p13', '13_Ringkas_P1_Arsitektur', p13_ringkas_p1),
        ('z4_p14', '14_Ringkas_P2_Containerization', p14_ringkas_p2),
        ('z4_p15', '15_Ringkas_P3_Autoscaling', p15_ringkas_p3),
        ('z4_p16', '16_Ringkas_P4_Disaster_Recovery', p16_ringkas_p4),
        ('z4_p17', '17_Ringkas_P5_CDN', p17_ringkas_p5),
    ]
    for pid, name, fn in pages:
        if pid.startswith('z4_p1') and pid in ('z4_p13', 'z4_p14', 'z4_p15', 'z4_p16', 'z4_p17'):
            pb = PageBuilder(pid, name, width=1380, height=555)
        else:
            h = 985 if pid == 'z4_p01' else (970 if pid == 'z4_p03' else 780)
            pb = PageBuilder(pid, name, width=1520, height=h)
        fn(pb)
        mxfile.append(pb.to_diagram_elem())

    ET.indent(mxfile, space='  ')
    OUT_FILE.write_text(ET.tostring(mxfile, encoding='unicode'), encoding='utf-8')
    print(f'Wrote {len(pages)} canonical editable pages to {OUT_FILE}')


if __name__ == '__main__':
    main()


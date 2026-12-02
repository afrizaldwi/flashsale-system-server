import json
import os
from pathlib import Path
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
RES = ROOT / 'results' / 'multisite'
OUT = ROOT / 'docs' / 'multisite-redesign' / 'reports' / 'evidence'
OUT.mkdir(parents=True, exist_ok=True)

plt.rcParams.update({
    'font.family': 'DejaVu Sans',
    'font.size': 10,
    'axes.titlesize': 12,
    'axes.titleweight': 'bold',
    'axes.labelsize': 10,
    'figure.facecolor': 'white',
    'axes.facecolor': '#fbfcfe',
    'axes.grid': True,
    'grid.alpha': 0.3,
    'grid.linestyle': '--',
})

def load(rel):
    return json.loads((RES / rel).read_text(encoding='utf-8'))

# ---------------- CHART 1: C9 Diagnosis & Optimization ----------------
def make_chart1_c9():
    cands = [
        ('Cand 1\n(11 RTT / 12-pool)', 'c9-cand1/diag-1000vu-std-ramped.json'),
        ('Cand 2\n(6 RTT / pool=12)', 'c9-cand2/cand2-1000vu-std-ramped.json'),
        ('Cand 3a (Adopted)\n(6 RTT / pool=6)', 'c9-cand3/cand3a-1000vu-std-ramped.json'),
        ('Cand 3b (Counter)\n(3+3 BE / 3 Shards)', 'c9-cand3/cand3b-1000vu-3x3be-std-ramped.json'),
    ]
    labels, orders, errs, cat_p95, max_locks = [], [], [], [], []
    for label, path in cands:
        d = load(path)
        labels.append(label)
        orders.append(d['throughput']['createdOrders'])
        errs.append(d['technicalErrors']['pct'])
        cat_p95.append(d['latencyMs']['catalog']['p95'])
        locks = [sum(s.get('lockWaits', 0) for s in t.get('shards', {}).values()) for t in d.get('telemetrySamples', [])]
        max_locks.append(max(locks) if locks else 0)

    x = np.arange(len(labels))
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(13, 5.2))
    fig.suptitle('C9 Empirical Optimization Cycle (1,000 VU Standard Profile, 30s, 3 Shards)', fontsize=13, fontweight='bold')

    colors = ['#64748b', '#0284c7', '#16a34a', '#dc2626']
    bars = ax1.bar(x, orders, color=colors, width=0.56, edgecolor='#1e293b', linewidth=0.7)
    ax1.set_xticks(x)
    ax1.set_xticklabels(labels, fontsize=9)
    ax1.set_ylabel('Confirmed Orders (30s)')
    ax1.set_title('Confirmed Orders & Technical Error %')
    ax1.set_ylim(0, max(orders) * 1.18)
    for bar, val, err in zip(bars, orders, errs):
        ax1.text(bar.get_x() + bar.get_width()/2, val + 110, f"{val:,}\n({err:.2f}% err)", ha='center', va='bottom', fontsize=8.5, fontweight='bold')

    w = 0.36
    b1 = ax2.bar(x - w/2, cat_p95, width=w, color='#0ea5e9', label='Catalog p95 (ms)', edgecolor='#1e293b', linewidth=0.6)
    ax2_r = ax2.twinx()
    b2 = ax2_r.bar(x + w/2, max_locks, width=w, color='#f59e0b', label='Peak Total Lock Waits', edgecolor='#1e293b', linewidth=0.6)
    ax2_r.grid(False)
    ax2.set_xticks(x)
    ax2.set_xticklabels(labels, fontsize=9)
    ax2.set_ylabel('Catalog p95 Latency (ms)', color='#0369a1')
    ax2_r.set_ylabel('Peak Concurrent Lock Waits (3 Shards)', color='#b45309')
    ax2.set_title('Read Tail Latency vs Row-Lock Thrashing')
    ax2.set_ylim(0, max(cat_p95) * 1.25)
    ax2_r.set_ylim(0, max(max_locks) * 1.25)
    for bar, val in zip(b1, cat_p95):
        ax2.text(bar.get_x() + bar.get_width()/2, val + 10, f"{val:.0f}ms", ha='center', va='bottom', fontsize=8)
    for bar, val in zip(b2, max_locks):
        ax2_r.text(bar.get_x() + bar.get_width()/2, val + 1.5, f"{val}", ha='center', va='bottom', fontsize=8)
    lines1, labels1 = ax2.get_legend_handles_labels()
    lines2, labels2 = ax2_r.get_legend_handles_labels()
    ax2.legend(lines1 + lines2, labels1 + labels2, loc='upper right', fontsize=8.5)

    plt.tight_layout()
    fig.savefig(OUT / 'chart_1_c9_optimization.png', dpi=180)
    plt.close(fig)

# ---------------- CHART 2: C10 VU Ladder ----------------
def make_chart2_ladder():
    s = load('c10-bench/c10-summary.json')
    by_name = {r['run']: r for r in s['runsSummary']}
    tiers = [
        ('10 VU\n(Standard)', ['c10-10vu-r1', 'c10-10vu-r2']),
        ('100 VU\n(Standard)', ['c10-100vu-r1', 'c10-100vu-r2']),
        ('500 VU\n(Standard)', ['c10-500vu-r1', 'c10-500vu-r2']),
        ('1000 VU\n(Std 60s)', ['c10-1000vu-60s-r1', 'c10-1000vu-60s-r2']),
    ]
    labels, rps, conf_s, cat_p95, co_p95, err_pct = [], [], [], [], [], []
    for lbl, keys in tiers:
        vals = [by_name[k] for k in keys]
        labels.append(lbl)
        rps.append(np.mean([v['rps'] for v in vals]))
        conf_s.append(np.mean([v['confirmedPerSec'] for v in vals]))
        cat_p95.append(np.mean([v['p95CatMs'] for v in vals]))
        co_p95.append(np.mean([v['p95CoMs'] for v in vals]))
        err_pct.append(max(v['techErrPct'] for v in vals))

    x = np.arange(len(labels))
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(13, 5.2))
    fig.suptitle('C10 Scalability Ladder (10 -> 100 -> 500 -> 1,000 VUs, Mean of Paired Runs)', fontsize=13, fontweight='bold')

    w = 0.36
    b1 = ax1.bar(x - w/2, rps, width=w, color='#2563eb', label='Total RPS')
    ax1_r = ax1.twinx()
    b2 = ax1_r.bar(x + w/2, conf_s, width=w, color='#10b981', label='Confirmed Orders/sec')
    ax1_r.grid(False)
    ax1.set_xticks(x)
    ax1.set_xticklabels(labels)
    ax1.set_ylabel('Total Requests/sec (RPS)', color='#1d4ed8')
    ax1_r.set_ylabel('Confirmed Orders/sec', color='#047857')
    ax1.set_title('Throughput Scaling & Saturation Plateau')
    ax1.set_ylim(0, max(rps) * 1.22)
    ax1_r.set_ylim(0, max(conf_s) * 1.25)
    for bar, v in zip(b1, rps):
        ax1.text(bar.get_x() + bar.get_width()/2, v + 25, f"{v:.0f}", ha='center', va='bottom', fontsize=8.5)
    for bar, v, ep in zip(b2, conf_s, err_pct):
        ax1_r.text(bar.get_x() + bar.get_width()/2, v + 3, f"{v:.1f}/s\n({ep:.2f}%)", ha='center', va='bottom', fontsize=8)
    l1, lb1 = ax1.get_legend_handles_labels()
    l2, lb2 = ax1_r.get_legend_handles_labels()
    ax1.legend(l1 + l2, lb1 + lb2, loc='upper left', fontsize=8.5)

    ax2.plot(x, co_p95, marker='o', linewidth=2.3, color='#dc2626', label='Checkout p95 (ms)')
    ax2.plot(x, cat_p95, marker='s', linewidth=2.3, color='#0284c7', label='Catalog p95 (ms)')
    ax2.axhline(1000, color='#b91c1c', linestyle='--', linewidth=1.6, label='SLA Latency Gate (1,000 ms)')
    ax2.set_yscale('log')
    ax2.set_xticks(x)
    ax2.set_xticklabels(labels)
    ax2.set_ylabel('p95 Latency (ms, log scale)')
    ax2.set_title('Catalog vs Checkout Tail Latency (p95)')
    ax2.set_ylim(5, 14000)
    for xi, (yc, ycat) in enumerate(zip(co_p95, cat_p95)):
        ax2.annotate(f"{yc:,.0f} ms", (xi, yc), textcoords="offset points", xytext=(0, 9), ha='center', fontsize=8.5, fontweight='bold', color='#991b1b')
        ax2.annotate(f"{ycat:,.0f} ms", (xi, ycat), textcoords="offset points", xytext=(0, -14), ha='center', fontsize=8.5, color='#0369a1')
    ax2.legend(loc='upper left', fontsize=8.5)

    plt.tight_layout()
    fig.savefig(OUT / 'chart_2_c10_ladder_latency.png', dpi=180)
    plt.close(fig)

# ---------------- CHART 3: C10 1000-VU Profiles Comparison ----------------
def make_chart3_profiles():
    s = load('c10-bench/c10-summary.json')
    by_name = {r['run']: r for r in s['runsSummary']}
    profs = [
        ('Browse\n(100/0, 30s)', ['c10-1000vu-browse']),
        ('Workload A\n(95/5, 60s)', ['c10-1000vu-workload-a-r1', 'c10-1000vu-workload-a-r2']),
        ('C-Standard\n(80/20, 60s)', ['c10-1000vu-60s-r1', 'c10-1000vu-60s-r2']),
        ('C-Hot SKU\n(80/20, 60s)', ['c10-1000vu-c-hot-r1', 'c10-1000vu-c-hot-r2']),
        ('C-Hot-Skew\n(Shard A, 60s)', ['c10-1000vu-c-hot-skew-r1', 'c10-1000vu-c-hot-skew-r2']),
        ('H-Strict\n(10/90, 60s)', ['c10-1000vu-h-strict-r1']),
    ]
    labels, rps, co_p95, cat_p95, errs, confs = [], [], [], [], [], []
    for lbl, keys in profs:
        vals = [by_name[k] for k in keys]
        labels.append(lbl)
        rps.append(np.mean([v['rps'] for v in vals]))
        cat_p95.append(np.mean([v['p95CatMs'] for v in vals]))
        co_p95.append(np.mean([v['p95CoMs'] for v in vals]))
        errs.append(max(v['techErrPct'] for v in vals))
        confs.append(np.mean([v['confirmedPerSec'] for v in vals]))

    x = np.arange(len(labels))
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(14.2, 5.4))
    fig.suptitle('1,000-VU Multi-Profile Performance & Honest Gate Evaluation (3 Shards, Local Host)', fontsize=13, fontweight='bold')

    b1 = ax1.bar(x, rps, color=['#0ea5e9', '#14b8a6', '#2563eb', '#6366f1', '#8b5cf6', '#a855f7'], width=0.58)
    ax1.set_xticks(x)
    ax1.set_xticklabels(labels, fontsize=8.3)
    ax1.set_ylabel('Total Requests/sec (RPS)')
    ax1.set_title('Total RPS & Confirmed/sec (All 0.00%–0.25% Tech Err)')
    ax1.set_ylim(0, max(rps) * 1.2)
    for bar, v, c, e in zip(b1, rps, confs, errs):
        sub = f"{v:,.0f} rps\n{c:.1f} co/s\n({e:.2f}% err)" if c > 0 else f"{v:,.0f} rps\n(read only)\n({e:.2f}% err)"
        ax1.text(bar.get_x() + bar.get_width()/2, v + 45, sub, ha='center', va='bottom', fontsize=7.8)

    w = 0.38
    from matplotlib.patches import Patch
    bc = ax2.bar(x - w/2, cat_p95, width=w, color='#0284c7')
    bo = ax2.bar(x + w/2, co_p95, width=w, color=['#94a3b8' if v == 0 else ('#f59e0b' if v < 1600 else '#ef4444') for v in co_p95])
    sla_line = ax2.axhline(1000, color='#b91c1c', linestyle='--', linewidth=1.6, label='SLA Threshold (1,000 ms)')
    ax2.set_xticks(x)
    ax2.set_xticklabels(labels, fontsize=8.3)
    ax2.set_ylabel('p95 Latency (ms)')
    ax2.set_title('Tail Latency vs 1,000 ms Threshold')
    ax2.set_ylim(0, max(co_p95) * 1.2)
    for bar, v in zip(bc, cat_p95):
        ax2.text(bar.get_x() + bar.get_width()/2, v + 80, f"{v:.0f}", ha='center', va='bottom', fontsize=7.5)
    for bar, v in zip(bo, co_p95):
        if v > 0:
            ax2.text(bar.get_x() + bar.get_width()/2, v + 80, f"{v:,.0f}", ha='center', va='bottom', fontsize=7.8, fontweight='bold')
    ax2.legend(
        handles=[
            sla_line,
            Patch(facecolor='#0284c7', label='Catalog p95 (PASS <=1,000ms)'),
            Patch(facecolor='#f59e0b', label='Checkout p95 Workload A (1,294ms)'),
            Patch(facecolor='#ef4444', label='Checkout p95 Saturated (>4,500ms)'),
        ],
        loc='upper left',
        fontsize=8.0,
    )

    plt.tight_layout()
    fig.savefig(OUT / 'chart_3_c10_1000vu_profiles.png', dpi=180)
    plt.close(fig)

# ---------------- CHART 4: C8 Backend Elasticity + C7/C11 DR RTO ----------------
def make_chart4_elasticity_dr():
    c86 = load('c8-6-backend/c8-6-verification.json')
    c7 = load('c7-ha/c7-verification.json')
    c11 = load('c11-dr/c11-dr-verification.json')['results']
    c9_3a = load('c9-cand3/cand3a-1000vu-std-ramped.json')
    c9_3b = load('c9-cand3/cand3b-1000vu-3x3be-std-ramped.json')

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(14.2, 5.2))
    fig.suptitle('Backend Elasticity (C8.6 vs C9) & Disaster Recovery RTO Compliance (C7 & C11)', fontsize=13, fontweight='bold')

    # Left panel: non-saturated backend scaling vs saturated DB anti-pattern
    cats = ['App-Bound (40c)\n2+2 Backends', 'App-Bound (40c)\n3+3 Backends', 'DB-Saturated (1k)\n2+2 Backends', 'DB-Saturated (1k)\n3+3 Backends']
    vals = [
        c86['matchedComparison']['baselineRun2x2']['rps'],
        c86['matchedComparison']['expandedRun3x3']['rps'],
        c9_3a['throughput']['confirmedPerSec'],
        c9_3b['throughput']['confirmedPerSec'],
    ]
    subtxt = [
        f"p95: {c86['matchedComparison']['baselineRun2x2']['p95Ms']}ms",
        f"p95: {c86['matchedComparison']['expandedRun3x3']['p95Ms']}ms\n(+81.1% RPS)",
        f"{c9_3a['throughput']['createdOrders']:,} orders",
        f"{c9_3b['throughput']['createdOrders']:,} orders\n(-9.2% saturated!)",
    ]
    x1 = np.arange(len(cats))
    b1 = ax1.bar(x1, vals, color=['#38bdf8', '#16a34a', '#64748b', '#dc2626'], width=0.54)
    ax1.set_xticks(x1)
    ax1.set_xticklabels(cats, fontsize=8.4)
    ax1.set_ylabel('Throughput (RPS for 40c / Conf/s for 1k VU)')
    ax1.set_title('Why App Scaling Helps App-Bound Load, Hurts DB-Bound')
    ax1.set_ylim(0, max(vals) * 1.28)
    for bar, v, s_lbl in zip(b1, vals, subtxt):
        ax1.text(bar.get_x() + bar.get_width()/2, v + 4, f"{v:.1f}\n{s_lbl}", ha='center', va='bottom', fontsize=8)

    # Right panel: C7 & C11 DR RTO vs 300s target
    dr_items = [
        ('C7 Site S\nSite Failover', c7['site-sOutage']['failoverMs'] / 1000.0, 'DEGRADED (0 lost)'),
        ('C7 Site J\nSite Failover', c7['site-jOutage']['failoverMs'] / 1000.0, 'DEGRADED (0 lost)'),
        ('DR-S05\nSite S Down', c11['DR-S05']['rtoMs'] / 1000.0, "56/56 ACKs verified"),
        ('DR-S04\nSite J Down', c11['DR-S04']['rtoMs'] / 1000.0, "66/66 ACKs verified"),
        ('DR-S07 Shard A\nCut-Only Restore', float(c11['DR-S07']['rtoSeconds']), 'RPO=117s (no WAL)'),
        ('DR-S09 Both Sites\nCut + WAL Replay', float(c11['DR-S09']['rtoSeconds']), '9/9 post-cut ACK\n(0 missing!)'),
    ]
    y_pos = np.arange(len(dr_items))
    rtos = [d[1] for d in dr_items]
    notes = [d[2] for d in dr_items]
    bar_cols = ['#0ea5e9', '#0284c7', '#10b981', '#059669', '#f59e0b', '#6366f1']
    bh = ax2.barh(y_pos, rtos, color=bar_cols, height=0.58)
    ax2.axvline(300, color='#b91c1c', linestyle='--', linewidth=1.6, label='RTO Target (<= 300s)')
    ax2.set_yticks(y_pos)
    ax2.set_yticklabels([d[0] for d in dr_items], fontsize=8.5)
    ax2.invert_yaxis()
    ax2.set_xlabel('Measured Recovery Time Objective (Seconds)')
    ax2.set_title('Disaster Recovery RTO & ACK Verification (All <= 300s)')
    ax2.set_xlim(0, 420)
    for idx, (bar, v, note) in enumerate(zip(bh, rtos, notes)):
        if idx == len(dr_items) - 1:
            ax2.text(v - 8, bar.get_y() + bar.get_height()/2, f"{v:.1f}s | 9/9 post-cut ACK (0 missing!)", va='center', ha='right', fontsize=8, color='white', fontweight='bold')
        else:
            ax2.text(v + 5, bar.get_y() + bar.get_height()/2, f"{v:.1f}s | {note}", va='center', fontsize=8)
    ax2.legend(loc='upper right', fontsize=8.5)

    plt.tight_layout()
    fig.savefig(OUT / 'chart_4_c8_c11_elasticity_dr.png', dpi=180)
    plt.close(fig)

# ---------------- CHART 5: R1 Controlled 2 vs 3 vs 4 Shard Scaling ----------------
def make_chart5_r1():
    r1 = load('r1-scalability/r1-summary.json')
    by_run = {m['run']: m for m in r1['matrix']}
    shards = [2, 3, 4]
    inc = [by_run[f'r1-inc-n{n}'] for n in shards]
    fix = [by_run[f'r1-fixed-n{n}'] for n in shards]

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(13.6, 5.2))
    fig.suptitle('R1 Controlled Shard Scalability (500 VU, C-Standard 40/60 Multi-Item, 30s)', fontsize=13, fontweight='bold')

    x = np.arange(len(shards))
    w = 0.34
    b_inc = ax1.bar(x - w/2, [m['k6ConfPerSec'] for m in inc], width=w, color='#0ea5e9', label='Incremental (448m/PG)')
    b_fix = ax1.bar(x + w/2, [m['k6ConfPerSec'] for m in fix], width=w, color='#16a34a', label='Fixed Budget (2,688m / 7.2 vCPU)')
    ax1.set_xticks(x)
    ax1.set_xticklabels([f'N = {n} Shards' for n in shards])
    ax1.set_ylabel('Confirmed Orders / sec (k6)')
    ax1.set_title('Aggregate Confirmed Rate vs Shared Host NVMe Ceiling')
    ax1.set_ylim(0, 290)
    for bar in list(b_inc) + list(b_fix):
        v = bar.get_height()
        ax1.text(bar.get_x() + bar.get_width()/2, v + 4, f"{v:.1f}/s", ha='center', va='bottom', fontsize=8.5, fontweight='bold')
    ax1.legend(loc='lower right', fontsize=8.5)

    p95_inc = [m['p95CoSuccMs'] for m in inc]
    p95_fix = [m['p95CoSuccMs'] for m in fix]
    wal_inc = [np.mean([v['avgWalSyncPerCommitMs'] for v in m['perShard'].values() if v.get('avgWalSyncPerCommitMs')]) for m in inc]
    ax2_r = ax2.twinx()
    ax2_r.grid(False)
    l1 = ax2.plot(x, p95_inc, 'o-', color='#dc2626', linewidth=2.2, label='Checkout Success p95 (Inc, ms)')
    l2 = ax2.plot(x, p95_fix, 's--', color='#f97316', linewidth=2.0, label='Checkout Success p95 (Fixed, ms)')
    b_wal = ax2_r.bar(x, wal_inc, width=0.28, alpha=0.35, color='#6366f1', label='Mean WAL fsync / commit (ms)')
    ax2.set_xticks(x)
    ax2.set_xticklabels([f'N = {n} Shards' for n in shards])
    ax2.set_ylabel('Checkout Success p95 (ms)', color='#b91c1c')
    ax2_r.set_ylabel('WAL Fsync Time / Commit (ms)', color='#4338ca')
    ax2.set_title('Tail Latency Improves While Shared SSD WAL Queue Grows')
    ax2.set_ylim(0, 3900)
    ax2_r.set_ylim(0, 6.2)
    for xi, v1, vw in zip(x, p95_inc, wal_inc):
        y_off = -230 if xi == 2 else 95
        ax2.text(xi, v1 + y_off, f"{v1:.0f}ms", ha='center', fontsize=8.5, color='#b91c1c', fontweight='bold')
        ax2_r.text(xi, vw + 0.16, f"{vw:.2f}ms", ha='center', fontsize=8.2, color='#4338ca')
    lines = l1 + l2 + [b_wal]
    ax2.legend(lines, [l.get_label() for l in lines], loc='upper right', fontsize=8.0)

    plt.tight_layout()
    fig.savefig(OUT / 'chart_5_r1_shard_scaling.png', dpi=180)
    plt.close(fig)


# ---------------- CHART 6: R2 Checkout Profile Optimization (Cand 4a) ----------------
def make_chart6_r2():
    runs = [
        ('Pre-Opt\n(pool=6 shared)', 'r2-opt/r2-preopt-500vu.json'),
        ('Cand 4a (Winner)\n(key=4, 1-RTT CTE)', 'r2-opt/r2-cand4a-500vu.json'),
        ('Cand 4b\n(w=4, key=4)', 'r2-opt/r2-cand4b-500vu.json'),
        ('Cand 4c\n(w=6, key=8)', 'r2-opt/r2-cand4c-500vu.json'),
    ]
    labels, confs, cross_kb, cross_pool, cross_lock = [], [], [], [], []
    for lbl, rel in runs:
        d = load(rel)
        labels.append(lbl)
        confs.append(d['throughput']['k6ConfirmedPerSec'])
        jp = d.get('checkoutProfileSnap', {}).get('site-j', [{}])[0]
        ph = jp.get('byPath', {}).get('created:crossShard', {}).get('avgPhasesMs', {})
        cross_kb.append(ph.get('keyBinding', 0))
        cross_pool.append(ph.get('pool', 0))
        cross_lock.append(ph.get('productLocks', 0))

    x = np.arange(len(labels))
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(13.6, 5.2))
    fig.suptitle('R2 Write-Path Component Profiling & Candidate 4a Optimization (500 VU, C-Standard 40/60)', fontsize=13, fontweight='bold')

    cols = ['#64748b', '#16a34a', '#0ea5e9', '#f59e0b']
    b = ax1.bar(x, confs, color=cols, width=0.54, edgecolor='#1e293b')
    ax1.set_xticks(x)
    ax1.set_xticklabels(labels, fontsize=8.6)
    ax1.set_ylabel('Confirmed Orders / sec (k6)')
    ax1.set_title('Confirmed Throughput (+22.2% in Cand 4a)')
    ax1.set_ylim(0, max(confs) * 1.2)
    for bar, v in zip(b, confs):
        ax1.text(bar.get_x() + bar.get_width()/2, v + 4, f"{v:.1f}/s", ha='center', fontsize=9, fontweight='bold')

    ax2.bar(x, cross_kb, width=0.52, color='#6366f1', label='keyBinding (keyPools 1-RTT)')
    ax2.bar(x, cross_pool, bottom=cross_kb, width=0.52, color='#0ea5e9', label='writerPools Queue Wait')
    bot2 = [a + b for a, b in zip(cross_kb, cross_pool)]
    ax2.bar(x, cross_lock, bottom=bot2, width=0.52, color='#f59e0b', label='FOR UPDATE Product Locks')
    ax2.set_xticks(x)
    ax2.set_xticklabels(labels, fontsize=8.6)
    ax2.set_ylabel('Mean Phase Duration (ms, Cross-Shard Path)')
    ax2.set_title('Cross-Shard Checkout Component Latency Breakdown')
    totals = [a + b + c for a, b, c in zip(cross_kb, cross_pool, cross_lock)]
    ax2.set_ylim(0, max(totals) * 1.22)
    for xi, tot in zip(x, totals):
        ax2.text(xi, tot + 35, f"{tot:.0f}ms", ha='center', fontsize=8.8, fontweight='bold')
    ax2.legend(loc='upper right', fontsize=8.2)

    plt.tight_layout()
    fig.savefig(OUT / 'chart_6_r2_cand4a_profile.png', dpi=180)
    plt.close(fig)


# ---------------- CHART 7: R3 VU Ladder & 1,000-VU Matrix ----------------
def make_chart7_r3():
    r3 = load('r3-c10/r3-summary.json')
    by_run = {r['run']: r for r in r3['summaryRows']}
    lad_names = ['r3-ladder-10vu', 'r3-ladder-100vu', 'r3-ladder-200vu', 'r3-ladder-300vu', 'r3-ladder-500vu']
    lad = [by_run[n] for n in lad_names]

    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(14.0, 5.3))
    fig.suptitle('R3 Acceptance Ladder (Max Qualifying <=1,000 ms @ 200 VU) & Mandatory 1,000-VU Profiles', fontsize=13, fontweight='bold')

    x1 = np.arange(len(lad))
    ax1_r = ax1.twinx()
    ax1_r.grid(False)
    b1 = ax1.bar(x1, [r['k6ConfPerSec'] for r in lad], width=0.45, color='#10b981', alpha=0.85, label='Confirmed Orders/s')
    l1 = ax1_r.plot(x1, [r['coSuccessP95Ms'] for r in lad], 'o-', color='#dc2626', linewidth=2.2, label='Checkout Success p95 (ms)')
    ax1_r.axhline(1000, color='#b91c1c', linestyle='--', linewidth=1.4, label='1,000 ms SLA Gate')
    ax1.set_xticks(x1)
    ax1.set_xticklabels([f"{r['vus']} VU" for r in lad])
    ax1.set_ylabel('Confirmed Orders / sec', color='#047857')
    ax1_r.set_ylabel('Checkout Success p95 (ms)', color='#b91c1c')
    ax1.set_title('C-Standard (40/60 Multi-Item) VU Ladder')
    ax1.set_ylim(0, 290)
    ax1_r.set_ylim(0, 3400)
    for bar, r in zip(b1, lad):
        ax1.text(bar.get_x() + bar.get_width()/2, bar.get_height() + 4, f"{r['k6ConfPerSec']:.1f}/s", ha='center', fontsize=8)
        ax1_r.text(bar.get_x() + bar.get_width()/2, r['coSuccessP95Ms'] + 80, f"{r['coSuccessP95Ms']:.0f}ms", ha='center', fontsize=8, color='#991b1b')
    h1, lb1 = ax1.get_legend_handles_labels()
    h2, lb2 = ax1_r.get_legend_handles_labels()
    ax1.legend(h1 + h2, lb1 + lb2, loc='upper left', fontsize=8.0)

    profs = [
        ('Workload A\n(95/5)', ['r3-1000vu-workload-a-r1', 'r3-1000vu-workload-a-r2']),
        ('C-Standard\n(40/60 r1/r2)', ['r3-1000vu-cstd-r1', 'r3-1000vu-cstd-r2']),
        ('CO-Heavy\n(20/80)', ['r3-1000vu-coheavy-r1', 'r3-1000vu-coheavy-r2']),
        ('C-Hot\n(SKU #1)', ['r3-1000vu-chot-r1', 'r3-1000vu-chot-r2']),
        ('C-Hot-Skew\n(80:20)', ['r3-1000vu-chotskew-r1', 'r3-1000vu-chotskew-r2']),
        ('H-Strict\n(10/90 0ms)', ['r3-1000vu-hstrict-r1', 'r3-1000vu-hstrict-r2']),
    ]
    xp = np.arange(len(profs))
    cat_m = [np.mean([by_run[k]['catP95Ms'] for k in ks]) for _, ks in profs]
    co_m = [np.mean([by_run[k]['coSuccessP95Ms'] for k in ks]) for _, ks in profs]
    ax2.bar(xp - 0.18, cat_m, width=0.34, color='#0284c7', label='Catalog p95 (ms)')
    ax2.bar(xp + 0.18, co_m, width=0.34, color='#ef4444', label='Checkout Success p95 (ms)')
    ax2.axhline(1000, color='#b91c1c', linestyle='--', linewidth=1.4, label='1,000 ms Gate')
    ax2.set_xticks(xp)
    ax2.set_xticklabels([p[0] for p in profs], fontsize=8.0)
    ax2.set_ylabel('Mean p95 Latency Across Runs (ms)')
    ax2.set_title('Mandatory 1,000-VU × 60s Profiles (Catalog vs Checkout)')
    ax2.set_ylim(0, max(co_m) * 1.18)
    for xi, vc, vw in zip(xp, cat_m, co_m):
        ax2.text(xi - 0.18, vc + 120, f"{vc:.0f}", ha='center', fontsize=7.5, color='#0369a1')
        ax2.text(xi + 0.18, vw + 120, f"{vw:.0f}", ha='center', fontsize=7.5, color='#991b1b')
    ax2.legend(loc='upper left', fontsize=8.0)

    plt.tight_layout()
    fig.savefig(OUT / 'chart_7_r3_ladder_waiting_room.png', dpi=180)
    plt.close(fig)


# ---------------- CHART 8: R4 V2 Strict DR & Dual-Site Reconstruction ----------------
def make_chart8_r4():
    r4 = load('r4-dr-v2/r4-dr-v2-verification.json')['results']
    c11 = load('c11-dr/c11-dr-verification.json')['results']
    items = [
        ('R4-V2 All Backend-J\nDown', r4['DR-R4-ALL-BE-DOWN']['rtoSeconds'], f"0 lost ({r4['DR-R4-ALL-BE-DOWN']['ackedVerified']} ACKs, 0 mis)"),
        ('R4-V2 Full Site J\nNet Isolation', r4['DR-R4-NET-ISOLATE']['failoverRtoSec'], f"exit {r4['DR-R4-NET-ISOLATE']['fencedOldPrimaryExitCode']} | {r4['DR-R4-NET-ISOLATE']['ackedVerified']} ACKs"),
        ('R4-V2 Scheduled Dump\nShard A Restore', r4['DR-R4-SCHED-RESTORE']['rtoSeconds'], f"{r4['DR-R4-SCHED-RESTORE']['shardAAcksVerified']} full-snapshot ACKs"),
        ('R4-V2 Dual-Copy Shard A\nWAL Replay (PASS)', r4['DR-R4-SHARD-PAIR-WAL-PASS']['rtoSeconds'], f"0 lost (bound {r4['DR-R4-SHARD-PAIR-WAL-PASS']['temporalRpoBoundSeconds']}s)"),
        ('R4-V2 Dual-Site FULL\nWipe Cycle 1', r4['DR-R4-DUAL-SITE-FULL-1']['serviceRtoExactSeconds'], f"{r4['DR-R4-DUAL-SITE-FULL-1']['totalRecoveredBeforeReplay']:,} pre-replay | bound {r4['DR-R4-DUAL-SITE-FULL-1']['temporalRpoBoundSeconds']}s"),
        ('R4-V2 Dual-Site FULL\nWipe Cycle 2', r4['DR-R4-DUAL-SITE-FULL-2']['serviceRtoExactSeconds'], f"{r4['DR-R4-DUAL-SITE-FULL-2']['totalRecoveredBeforeReplay']:,} pre-replay | bound {r4['DR-R4-DUAL-SITE-FULL-2']['temporalRpoBoundSeconds']}s"),
        ('C11 S07 Negative Ctrl\nCut-Only (NO WAL)', c11['DR-S07']['rtoSeconds'], f"RPO FAIL ({c11['DR-S07']['rpoBoundaryAgeSeconds']}s > 60s)"),
    ]
    fig, ax = plt.subplots(figsize=(12.6, 5.2))
    y = np.arange(len(items))
    vals = [x[1] for x in items]
    cols = ['#0ea5e9', '#0284c7', '#10b981', '#059669', '#4f46e5', '#4338ca', '#dc2626']
    bars = ax.barh(y, vals, color=cols, height=0.58)
    ax.axvline(300, color='#b91c1c', linestyle='--', linewidth=1.6, label='RTO Target (<= 300s)')
    ax.set_yticks(y)
    ax.set_yticklabels([x[0] for x in items], fontsize=9)
    ax.invert_yaxis()
    ax.set_xlabel('Measured Recovery Time Objective (Seconds)')
    ax.set_title('R4-V2 Strict Pre-Replay Disaster Recovery vs Preserved DR-S07 Negative Control')
    ax.set_xlim(0, 360)
    for bar, v, note in zip(bars, vals, [x[2] for x in items]):
        ax.text(v + 5, bar.get_y() + bar.get_height()/2, f"{v:.1f}s — {note}", va='center', fontsize=8.3, fontweight='bold')
    ax.legend(loc='lower right', fontsize=9)
    plt.tight_layout()
    fig.savefig(OUT / 'chart_8_r4_dr_complete.png', dpi=180)
    plt.close(fig)


# ---------------- CHART 9: R5/F2 WAN RTT Proxy Ladder & Recalculated 1M Model ----------------
def make_chart9_r5():
    r5 = load('r5-capacity/r5-1m-model.json')
    f2 = load('f2-capacity/f2-1m-model.json')
    wan_ladder = f2['wanQualifyingLadder16ms']['runs']
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(14.0, 5.2))
    fig.suptitle('F2 Protected SyncRep 16ms WAN Qualifying Ladder & Recalculated 1,000,000-User Sizing', fontsize=13, fontweight='bold')

    xw = np.arange(len(wan_ladder))
    ax1_r = ax1.twinx()
    ax1_r.grid(False)
    bw = ax1.bar(xw, [w['k6ConfPerSec'] for w in wan_ladder], width=0.45, color=['#94a3b8' if w['vus'] != 20 else '#16a34a' for w in wan_ladder], label='Confirmed Orders/s')
    ax1_r.plot(xw, [w['coSuccP95Ms'] for w in wan_ladder], 'o-', color='#dc2626', linewidth=2.2, label='Checkout p95 (ms)')
    ax1_r.axhline(1000, color='#b91c1c', linestyle='--', linewidth=1.4, label='1,000 ms SLA Gate')
    ax1.set_xticks(xw)
    ax1.set_xticklabels([f"{w['vus']} VU" for w in wan_ladder])
    ax1.set_ylabel('Confirmed Orders / sec (k6)', color='#047857')
    ax1_r.set_ylabel('Checkout Success p95 (ms)', color='#b91c1c')
    ax1.set_title('16ms Cross-Site WAN Ladder (Qualifying @ 20 VU = 35.8/s)')
    ax1.set_ylim(0, 82)
    ax1_r.set_ylim(0, 3100)
    for bar, w in zip(bw, wan_ladder):
        ax1.text(bar.get_x() + bar.get_width()/2, bar.get_height() + 1.5, f"{w['k6ConfPerSec']:.1f}/s", ha='center', fontsize=8.2, fontweight='bold')
        ax1_r.text(bar.get_x() + bar.get_width()/2, w['coSuccP95Ms'] + 90, f"{w['coSuccP95Ms']:.0f}ms", ha='center', fontsize=7.8, color='#991b1b', bbox=dict(boxstyle='round,pad=0.18', fc='white', ec='none', alpha=0.85))
    h1, lb1 = ax1.get_legend_handles_labels()
    h2, lb2 = ax1_r.get_legend_handles_labels()
    ax1.legend(h1 + h2, lb1 + lb2, loc='upper left', fontsize=7.8)

    sc = f2['scenarios']
    s_names = ['S1: 1M Visitors\n(Event 10m)', 'S2: 1M Conc.\n(Waiting Rm)', 'S3: 1M Conc.\n(Human Unthrot.)', 'S4: 1M Conc.\n(0.25s Bots)']
    s_shards = [
        sc['scenario1_1MTotalVisitorsEvent']['sizing']['shardsRequired'],
        sc['scenario2_1MConcurrentHumanWaitingRoom']['sizing']['shardsRequired'],
        sc['scenario3_1MConcurrentHumanUnthrottled']['sizing']['shardsRequired'],
        sc['scenario4_1MConcurrentAggressiveBots']['sizing']['shardsRequired'],
    ]
    xs = np.arange(len(s_names))
    bs = ax2.bar(xs, s_shards, color=['#16a34a', '#0ea5e9', '#f59e0b', '#dc2626'], width=0.52)
    ax2.set_yscale('log')
    ax2.set_xticks(xs)
    ax2.set_xticklabels(s_names, fontsize=8.3)
    ax2.set_ylabel('Required Database Shards (Log Scale, @ 9.55/s/shard)')
    ax2.set_title('F2 Recalculated Shards (Anchored on 20-VU 16ms WAN)')
    ax2.set_ylim(20, 180000)
    for bar, v in zip(bs, s_shards):
        ax2.text(bar.get_x() + bar.get_width()/2, v * 1.25, f"{v:,}", ha='center', fontsize=9, fontweight='bold')

    plt.tight_layout()
    fig.savefig(OUT / 'chart_9_r5_wan_1m_model.png', dpi=180)
    plt.close(fig)


# ---------------- CHART 10: F1 Deep Telemetry & Optimization Matrix ----------------
def make_chart10_f1():
    f1 = load('f1-perf/f1-summary.json')['runs']
    cands = [
        ('Cand 4a\n(Default Retained)', 'f1-baseline-cand4a-1000vu', 'f1-cand4a-repeat-200vu-r3'),
        ('F1-C1\n(Pool Sep.)', 'f1-c1-sep-1000vu', None),
        ('F1-C2\n(1-RTT keyBind)', 'f1-c2-atomiccte-1000vu', 'f1-c2-qual-200vu'),
        ('F1-C3\n(WAL GrpCmt)', 'f1-c3-groupcommit-1000vu', 'f1-c3-qual-200vu'),
    ]
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(14.0, 5.2))
    fig.suptitle('F1 Deep Component Telemetry: Write-Path Tradeoffs & Shared-SSD Bound', fontsize=13, fontweight='bold')

    x = np.arange(len(cands))
    k6_rates = [f1[k1000]['bench']['k6ConfPerSec'] for _, k1000, _ in cands]
    errs = [f1[k1000]['bench']['techErrorPct'] for _, k1000, _ in cands]
    p95_1000 = [f1[k1000]['bench']['coSuccP95Ms'] for _, k1000, _ in cands]
    ax1_r = ax1.twinx()
    ax1_r.grid(False)
    b1 = ax1.bar(x - 0.18, k6_rates, width=0.35, color=['#16a34a', '#0ea5e9', '#6366f1', '#f59e0b'], label='1,000-VU conf/s')
    l1 = ax1_r.plot(x + 0.18, p95_1000, 's--', color='#dc2626', linewidth=2, label='1,000-VU coSucc p95 (ms)')
    ax1.set_xticks(x)
    ax1.set_xticklabels([c[0] for c in cands], fontsize=8.4)
    ax1.set_ylabel('1,000-VU Confirmed Orders / s', color='#1e293b')
    ax1_r.set_ylabel('1,000-VU Checkout Success p95 (ms)', color='#b91c1c')
    ax1.set_title('1,000-VU Candidate Comparison (err% Annotated)')
    ax1.set_ylim(0, 265)
    ax1_r.set_ylim(0, 7200)
    for bar, rate, err in zip(b1, k6_rates, errs):
        ax1.text(bar.get_x() + bar.get_width()/2, rate + 4, f"{rate:.1f}/s\n({err:.2f}% err)", ha='center', fontsize=7.8, fontweight='bold')
    for xi, v in zip(x, p95_1000):
        ax1_r.text(xi + 0.18, v + 180, f"{v:,.0f}ms", ha='center', fontsize=8, color='#991b1b')
    h1, lb1 = ax1.get_legend_handles_labels()
    h2, lb2 = ax1_r.get_legend_handles_labels()
    ax1.legend(h1 + h2, lb1 + lb2, loc='upper right', fontsize=8.0)

    # Right: Disk writes vs WAL buffers full + 200-VU p95 qualification check
    q_labels = ['Cand 4a\n200 VU r2/r3', 'Cand 4a\n225 VU', 'Cand 4a\n250 VU', 'F1-C2\n200 VU', 'F1-C3\n200 VU']
    q_keys = ['f1-cand4a-repeat-200vu-r2', 'f1-cand4a-qual-225vu', 'f1-cand4a-qual-250vu', 'f1-c2-qual-200vu', 'f1-c3-qual-200vu']
    q_p95 = [f1[k]['bench']['coSuccP95Ms'] for k in q_keys]
    q_cols = ['#16a34a' if v <= 1000 else '#ef4444' for v in q_p95]
    xq = np.arange(len(q_labels))
    bq = ax2.bar(xq, q_p95, width=0.52, color=q_cols)
    ax2.axhline(1000, color='#b91c1c', linestyle='--', linewidth=1.5, label='1,000 ms Qualifying Gate')
    ax2.set_xticks(xq)
    ax2.set_xticklabels(q_labels, fontsize=8.2)
    ax2.set_ylabel('Checkout Success p95 (ms)')
    ax2.set_title('200-250 VU Sub-1,000 ms Qualification Check')
    ax2.set_ylim(0, max(q_p95) * 1.18)
    for bar, v in zip(bq, q_p95):
        ax2.text(bar.get_x() + bar.get_width()/2, v + 35, f"{v:.0f}ms", ha='center', fontsize=8.5, fontweight='bold')
    ax2.legend(loc='upper left', fontsize=8.2)

    plt.tight_layout()
    fig.savefig(OUT / 'chart_10_f1_telemetry_bottleneck.png', dpi=180)
    plt.close(fig)


# ---------------- CHART 11: Q1 & V4 Bounded 1M-Scale Reproducibility ----------------
def make_chart11_q1():
    q1 = load('q1-million/q1-summary.json')
    v4 = load('q1-million-v4/v4-summary.json')
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(14.4, 5.4))
    fig.suptitle('Q1 vs V4 Reproducibility & Operational-Overhead Audit (Cand 4a, N=3 -> 4 Autonomous)', fontsize=13, fontweight='bold')

    runs = [
        ('T1 Reqs\n(Q1 Init)', q1['t1']['k6Rps'], q1['t1']['latencyMs']['checkoutSuccess']['p95'], q1['t1']['techErrorPct']),
        ('T2 1M Vis\n(Q1 Init)', q1['t2']['k6Rps'], q1['t2']['latencyMs']['checkoutSuccess']['p95'], q1['t2']['techErrorPct']),
        ('T2 Repeat\n(V4 754k/20m)', v4['t2_repeat']['k6Rps'], v4['t2_repeat']['latencyMs']['checkoutSuccess']['p95'], v4['t2_repeat']['techErrorPct']),
        ('T3 1667/s\n(Q1 Init)', q1['t3']['event600s']['k6Rps'], q1['t3']['event600s']['latencyMs']['checkoutSuccess']['p95'], q1['t3']['event600s']['techErrorPct']),
        ('T3 5000/3s\n(V4 Base)', v4['t3_exact_repeat']['k6Rps'], v4['t3_exact_repeat']['latencyMs']['checkoutSuccess']['p95'], v4['t3_exact_repeat']['techErrorPct']),
        ('T3 OpsOv\n(+Bkp+Scaler)', v4['t3_operational_overhead']['k6Rps'], v4['t3_operational_overhead']['latencyMs']['checkoutSuccess']['p95'], v4['t3_operational_overhead']['techErrorPct']),
        ('T4 Over\n(1500 VU)', q1['t4']['overload']['k6Rps'], q1['t4']['overload']['latencyMs']['checkoutSuccess']['p95'], q1['t4']['overload']['techErrorPct']),
        ('Scarce 940\n(V4 Arrival)', v4['scarce_940_arrival']['k6Rps'], v4['scarce_940_arrival']['latencyMs']['checkoutSuccess']['p95'], v4['scarce_940_arrival']['techErrorPct']),
    ]
    x = np.arange(len(runs))
    rps_v = [r[1] for r in runs]
    p95_v = [r[2] for r in runs]
    err_v = [r[3] for r in runs]

    ax1_r = ax1.twinx()
    ax1_r.grid(False)
    b1 = ax1.bar(x - 0.18, rps_v, width=0.35, color=['#0284c7', '#2563eb', '#60a5fa', '#16a34a', '#f59e0b', '#d97706', '#dc2626', '#0d9488'], label='Measured HTTP RPS')
    ax1_r.plot(x + 0.18, p95_v, 'o--', color='#b91c1c', linewidth=1.9, label='coSucc p95 (ms)')
    ax1_r.axhline(1000, color='#ef4444', linestyle=':', linewidth=1.4, label='1,000 ms Gate')
    ax1.set_xticks(x)
    ax1.set_xticklabels([r[0] for r in runs], fontsize=7.3)
    ax1.set_ylabel('Total HTTP Requests / s')
    ax1_r.set_ylabel('Checkout Success p95 (ms)', color='#b91c1c')
    ax1.set_title('Throughput, coSucc p95 & Error % Across Initial vs V4 Repeats')
    ax1.set_ylim(0, max(rps_v) * 1.32)
    ax1_r.set_ylim(0, max(p95_v) * 1.28)
    for bar, rps_i, err_i in zip(b1, rps_v, err_v):
        ax1.text(bar.get_x() + bar.get_width()/2, rps_i + 40, f"{rps_i:,.0f}\n({err_i:.1f}%)", ha='center', fontsize=6.9, fontweight='bold')
    for xi, p95_i in zip(x, p95_v):
        ax1_r.text(xi + 0.18, p95_i + 200, f"{p95_i:,.0f}ms", ha='center', fontsize=6.8, color='#991b1b', bbox=dict(boxstyle='round,pad=0.12', fc='white', ec='none', alpha=0.82))
    h1, l1 = ax1.get_legend_handles_labels()
    h2, l2 = ax1_r.get_legend_handles_labels()
    ax1.legend(h1 + h2, l1 + l2, loc='upper left', fontsize=7.0, ncol=2)

    comp_labels = ['Q1 T2\n(Initial)', 'V4 T2\n(Repeat)', 'Q1 T3\n(1667/s)', 'V4 T3\n(Base 5k/3s)', 'V4 T3\n(Ops 3->4)']
    comp_done = [
        q1['t2']['visitorsCompleted'] / 1000.0,
        v4['t2_repeat']['visitorsCompleted'] / 1000.0,
        q1['t3']['event600s']['visitorsCompleted'] / 1000.0,
        v4['t3_exact_repeat']['preDeadlineCompleted'] / 1000.0,
        v4['t3_operational_overhead']['preDeadlineCompleted'] / 1000.0,
    ]
    comp_drop = [
        q1['t2']['droppedIterations'] / 1000.0,
        v4['t2_repeat']['droppedIterations'] / 1000.0,
        q1['t3']['event600s']['droppedIterations'] / 1000.0,
        v4['t3_exact_repeat']['droppedIterations'] / 1000.0,
        v4['t3_operational_overhead']['droppedIterations'] / 1000.0,
    ]
    xc = np.arange(len(comp_labels))
    w = 0.36
    bd = ax2.bar(xc - w/2, comp_done, width=w, color='#16a34a', label='Completed Within Gate (k)')
    bdr = ax2.bar(xc + w/2, comp_drop, width=w, color='#f97316', label='Dropped / Deadline Miss (k)')
    ax2.axhline(1000, color='#1e293b', linestyle='--', linewidth=1.2, label='1,000k (1M) Target')
    ax2.set_xticks(xc)
    ax2.set_xticklabels(comp_labels, fontsize=8.0)
    ax2.set_ylabel('Visitors (Thousands)')
    ax2.set_title('Completed vs Dropped Arrivals (Single-Host Repeat Variance)')
    ax2.set_ylim(0, 1180)
    for bar, v in zip(bd, comp_done):
        ax2.text(bar.get_x() + bar.get_width()/2, v + 18, f"{v:,.0f}k", ha='center', fontsize=7.6, fontweight='bold', color='#166534')
    for bar, v in zip(bdr, comp_drop):
        if v > 0:
            ax2.text(bar.get_x() + bar.get_width()/2, v + 18, f"{v:,.0f}k", ha='center', fontsize=7.5, color='#9a3412')
    ax2.legend(loc='upper right', fontsize=7.6)

    plt.tight_layout()
    fig.savefig(OUT / 'chart_11_q1_million_tests.png', dpi=180)
    plt.close(fig)


if __name__ == '__main__':
    make_chart1_c9()
    make_chart2_ladder()
    make_chart3_profiles()
    make_chart4_elasticity_dr()
    make_chart5_r1()
    make_chart6_r2()
    make_chart7_r3()
    make_chart8_r4()
    make_chart9_r5()
    make_chart10_f1()
    make_chart11_q1()
    print('GENERATED 11 CHARTS in', OUT)

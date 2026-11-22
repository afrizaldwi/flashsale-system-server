# Audit pasca siklus Codex C0–C10 — c5bea330

**Tanggal bukti:** 21 November 2026  
**Status keseluruhan:** PARTIAL  
**Basis:** ZIP proyek `Flash-sale_E-Commerce (2)(3).zip`, `results/engineering-cycle-20261121-c5bea330/FINAL_ACCEPTANCE.md`, checkpoint C0–C10, source dan artefak uji.

## Ringkasan penerimaan

| Area | Status | Ringkasan |
|---|---|---|
| P1 | PASS | Redis-backed demo session, browser checkout, retry idempotent, buyer-scoped history dan invariant stok/order |
| P2 | PASS dalam fixture | Lima layanan inti P2 ditambah redis-session pada deployment default; routing dan persistensi diuji |
| P3 | PARTIAL | 100 VU lulus dua kali; 250 VU tidak lulus berulang; 500–1.000 VU gagal error gate; autoscaler scale-in gagal |
| P4 | PASS dalam fixture | Physical base/WAL/PITR ditambah receipt-ledger replay; T01/T02/T03 memenuhi target lokal |
| P5 | PASS dalam fixture | 28 objek termasuk 10 bundle CSS/JS; dua edge, hash verification dan fallback Express |
| C0 | PARTIAL | Baseline dan resource map tersedia; Git metadata dan pre-run logical fingerprint database/MinIO tidak tersedia |
| C1 | PASS | Sesi bersama lintas backend dan fail-closed Redis |
| C2 | PASS | Browser flow, address snapshot, simulated payment dan idempotent replay |
| C3 | PARTIAL | Profiling tersedia; sumber seluruh TCP refusal belum terlokalisasi |
| C4 | PARTIAL | Inline receipt improves throughput but fails heavy-load error gate |
| C5 | NOT ADOPTED | Product-owned write partition rejected at design gate; recovery cut across owners not proven |
| C6 | PARTIAL | 100 VU repeated pass; 1,000 VU fails |
| C7 | PASS | Local PITR plus ledger reconciliation; same-host limitation |
| C8 | PASS | 28 static objects and both-edge fallback |
| C9 | PASS, model only | Low/base/high capacity model; no multi-host validation |
| C10 | PARTIAL | Performance and autoscaling acceptance remain open |

## P3 — hasil terbaru

Workload acceptance menggunakan 60 detik, 10% katalog/90% checkout, cart dua item, dua backend, synthetic session buyer, zero think time, dan warm-up tiga detik. Login pada VU pertama menjadi bagian dari authenticated flow; kegagalan login masuk technical error, sehingga sebagian iterasi gagal sebelum checkout.

| VU | Error R1 | Commit/s R1 | Error R2 | Commit/s R2 |
|---:|---:|---:|---:|---:|
| 100 | 0,00% | 250,77 | 0,00% | 273,82 |
| 250 | 1,72% | 280,26 | 6,61% | 302,88 |
| 500 | 56,53% | 305,72 | 57,39% | 319,74 |
| 750 | 75,02% | 271,35 | 87,49% | 216,75 |
| 1.000 | 93,85% | 180,29 | 93,48% | 180,40 |

Highest repeated passing tier: 100 VU. The 250-VU pair straddles the 5% threshold. At 1,000 VU the control ladder fails. CPU autoscaling reached 3 replicas but did not return to 2 within 420 seconds. Operator 2→6→2 recorded 457 attempts, 456 verified keys and one failed assertion; DB audit still found zero invariant violations.

The matched inline-receipt experiment improved throughput from 77,02 to 117,29 and 82,50 to 114,45 new commits/s, but technical errors remained 80,47% and 81,80%. The flag remains disabled. No write-partition candidate was implemented or benchmarked.

## P4 — recovery result

| Test | RTO | Receipt-boundary age | Pre-replay ACK gap | Final verified |
|---|---:|---:|---:|---:|
| T01 asynchronous promotion | 13,039 s | 0,111 s | 0/57 | 496/496 |
| T02 forced primary deletion + PITR | 25,384 s | 2,463 s | 25/91 | 367/367 |
| T03 primary and standby unavailable + PITR | 23,844 s | 1,714 s | 18/87 | 379/379 |

PITR alone left ACK gaps in T02/T03. The independent ledger replay reconstructed exact orders using original idempotency keys and canonical payloads. Final audit found no missing/mismatched/unverified receipts. Receipt-boundary age is a client timestamp approximation with probe/network/clock uncertainty. Archive and ledger remain on the same physical host.

A separate `remote_apply` test measured median sequential latency 16.10 ms asynchronous versus 17.60 ms synchronous, and throughput 61.81 versus 53.81 commit/s. Standby/network loss withheld acknowledgement. The default remains asynchronous.

## P5 — CDN result

Manifest contains 28 objects including 10 fingerprinted CSS/JS bundles. Both edges returned matching hashes. At 1,000 asset VUs, direct delivery measured 2,048.48 req/s and p95 665.68 ms; CDN measured 3,865.74 req/s and p95 152.62 ms. Errors were 3.01% direct and 0.99% CDN. Both-edge failure used private Express fallback and returned HTTP 200 with correct hash. Each tier had one run per mode, 20 seconds and 0.2-second client think time.

## Architecture decisions

- Retain one PostgreSQL primary as the local transactional baseline.
- Do not claim that one global writer is sufficient for one million simultaneous users.
- Do not adopt inline receipt; candidate remains disabled.
- Do not adopt generic Stage C two-writer/2PC or PostgreSQL-backed queue.
- Product-owned partitioning was rejected before implementation because consistent recovery across owners/decision home was not proven.
- Keep asynchronous R1 as default; `remote_apply` remains a measured experiment.
- Redis is session state only, not order or inventory storage.
- P4 acceptance is based on PITR plus ledger reconciliation, not PITR alone.
- P5 CDN covers the 28-object manifest including CSS/JS, with Express fallback if both edges fail.
- One-million-user results remain a mathematical model; capacity unit rates are assumptions.

## Resource integrity and remaining uncertainty

The final inventory reports 18 intake containers, 27 intake volumes and 17 intake networks preserved, with zero run fixtures remaining. Eight protected container identities and volume attachments matched. Fifteen verified unused image tags were removed; shared images and builder cache were retained. Original backup and DOCX hashes matched. Four legacy frontend entry files were restored to intake SHA-256 after a temporary bind-mount 404; all ten legacy CSS/JS URLs then returned HTTP 200.

The run did not have a pre-run logical fingerprint of every persistent database row or MinIO object. Therefore, it cannot claim a complete content-level comparison of those persistent stores. No Git metadata was present, so branch/commit provenance cannot be independently checked. No commit, push or GitHub operation occurred.

## Sumber primer dalam proyek

- `results/engineering-cycle-20261121-c5bea330/FINAL_ACCEPTANCE.md`
- `results/engineering-cycle-20261121-c5bea330/C0.md` through `C10.md`
- `results/engineering-cycle-20261121-c5bea330/changed-files.txt`
- `results/engineering-cycle-20261121-c5bea330/final-resource-inventory.txt`
- `docs/implementation-review/Revisi/C3_PERFORMANCE_AUTOSCALING_FINAL.md`
- `docs/implementation-review/Revisi/C4_DISASTER_RECOVERY_FINAL.md`
- `docs/implementation-review/Revisi/C5_REGRESSION_VERIFICATION.md`
- `docs/implementation-review/Revisi/C6_FINAL_ACCEPTANCE.md`
- `docs/scale-optimization/Revisi/03_INVENTORY_PARTITIONING_DECISION.md`
- `docs/scale-optimization/Revisi/05_ONE_MILLION_USER_ARCHITECTURE.md`
- `docs/scale-optimization/Revisi/07_ADOPTION_DECISION.md`

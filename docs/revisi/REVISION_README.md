# Flash Sale E-Commerce — Documentation Revision Package

**Revision date:** 21 November 2026  
**Source:** `Flash-sale_E-Commerce (2)(2).zip` and the two lecturer transcript files supplied in this conversation.  
**Scope:** Documentation only. No application code, Docker Compose files, database schema, backups or persistent volumes were modified.

## Files in this package

### Revised practicum reports
- `docs/reports/Laporan_Praktikum_P3_Stress_Test_Autoscaling_Revisi_2026-11-21.docx`
- `docs/reports/Laporan_Praktikum_P4_Disaster_Recovery_Revisi_2026-11-21.docx`
- `docs/reports/Laporan_Praktikum_P5_CDN_File_Management_Revisi_2026-11-21.docx`

### Architecture specification
- `docs/P1_Spesifikasi_Arsitektur_FlashSale_v2.4.docx` — original v2.3 baseline preserved, with a new v2.4 addendum.
- `docs/ARCHITECTURE_REVIEW_ADDENDUM_v2.4.md`
- `docs/diagrams/FlashSale_Arsitektur_P1-P5_v2.4_Editable.drawio` — four editable pages.
- PNG and DOT exports for the current P3, P4 and candidate scale-out diagrams.

### Updated technical evidence / decisions
- `docs/implementation-review/C3_PERFORMANCE_AUTOSCALING_FINAL.md`
- `docs/implementation-review/C4_DISASTER_RECOVERY_FINAL.md`
- `docs/implementation-review/C5_REGRESSION_VERIFICATION.md`
- `docs/implementation-review/C6_FINAL_ACCEPTANCE.md`
- `docs/implementation-review/REMAINING_ISSUES.md`
- `docs/scale-optimization/03_INVENTORY_PARTITIONING_DECISION.md`
- `docs/scale-optimization/05_ONE_MILLION_USER_ARCHITECTURE.md`
- `docs/scale-optimization/07_ADOPTION_DECISION.md`
- `docs/FLASHSALE_IMPLEMENTATION_v2.4.md`

## Important corrections

1. The latest 3-VU DR-T01 is 13.062 s / 4.253 s boundary age / 0 of 60 ACK missing.
2. The latest 3-VU DR-T02 is 20.799 s / 8.129 s boundary age / 36 of 57 ACK missing.
3. A separate 12-VU DR-T02 is 19.030 s / 8.924 s boundary age / 175 of 303 ACK missing. It is not merged with the 3-VU result.
4. The earlier 12.564 s / 15.123 s regression pair is retained as historical evidence, not labelled latest.
5. Stage C's generic two-writer/2PC protocol passed its isolated correctness/fault suite but reduced matched throughput substantially; it is not adopted.
6. The single-primary PostgreSQL deployment remains the local baseline, not the final claimed architecture for one million simultaneous users.
7. Redis-backed demo session continuity is approved next-cycle scope but is not implemented in the current Compose topology.
8. Current CDN routing covers `/assets/`; CSS and JavaScript remain outside CDN delivery.
9. RTO/snapshot-boundary timing compliance is not equivalent to complete acknowledged-order recovery.

## How to apply

Copy the revised files into the same relative paths in your local project. The report filenames include `_Revisi_2026-11-21` so the originals remain intact; rename them to the original report filenames only after reviewing and deciding to replace those copies. The v2.4 architecture specification is a new version; retain v2.3 for historical comparison.

The ZIP intentionally excludes application source, `.env` files, credentials, backups and raw benchmark folders. Existing evidence links inside Markdown refer to the matching paths in the original project archive. Keep the original `results/` tree when applying these documentation files.

**No Codex implementation has been performed as part of this package.** Codex should update technical Markdown only during the next implementation cycle with actual code/test evidence. After that, provide the updated ZIP and the practicum reports can be synchronized again.

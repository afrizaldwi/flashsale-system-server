# Flash Sale — R3 documentation update (22 November 2026)

This package contains the academic-document revisions prepared after reviewing the R3 R9–R17 evidence.

## Placement

Extract or merge the `docs/Revisi_P3_R3_2026_11-22/` directory into the repository root. The project already contains the technical Markdown checkpoints in that folder; this package adds the following subfolders:

- `reports/`: P3 report with R3 results and P4 report with R16 DR regression.
- `architecture/`: P3 architecture v1.5, P4 architecture v1.5 and master implementation v2.7.
- `audit/`: independent R3 evidence audit.
- `charts/`: original R3 plots copied from `results/p3/p3-1000vu-r3-20261122/plots/`.

No existing R3 Markdown or R2 revision document is overwritten. The new DOCX files are built from the latest R2 DOCX documents in `docs/Revisi_P3_R2_2026-11-22/` and retain their previous addenda.

## Current decision

P3 remains PARTIAL. Profile A fixed passed both seeds at 10/100/500/1,000 VU. Profile C automatic passed both seeds at 100/500/1,000 VU, but failed the 10-VU seed-137 mix gate. Profile C fixed missed p95 at 500 and 1,000 VU on seed 131. The 1,000-VU C automatic result stayed at two backend members; it is not evidence of scale-out benefit.

Keep five writer connections per backend. Reject cap ten. Guarded SQL remains opt-in for synthetic fixtures only. R16 P1/P2/P4/P5 regression and protected-resource custody passed.

## Validation

All five DOCX outputs were reopened successfully with python-docx after saving. The six R3 charts were copied from the uploaded ZIP. The audit summary checks the 51-trial catalog and the `created == auditOrders` reconciliation for every trial.

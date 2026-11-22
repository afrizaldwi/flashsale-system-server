# Flash Sale --- Documentation update after P3 R2 (22 November 2026)

This package updates selected DOCX documents after the R0--R8 cycle. It
does not overwrite prior documents.

## Contents

-   `reports/`: P3 report with R2 addendum; P4 report with a separate R7
    regression addendum.
-   `architecture/`: P3 architecture specification v1.4; P4 architecture
    specification v1.4; master implementation v2.6.
-   `audit/`: audit summary and acceptance interpretation.
-   `charts/`: R2 performance charts.
-   `evidence/`: copied R2 final decision, R0--R8, error attribution,
    R6/R7/R8 and predeclared F policy.

## Suggested placement in repository

Copy: - `reports/` to `docs/reports/Revisi_P3_R2_2026-11-22/` -
`architecture/` to `docs/architecture/Revisi_P3_R2_2026-11-22/` -
`audit/P3_R2_AUDIT_SUMMARY_2026-11-22.md` to
`docs/implementation-review/Revisi/`

Keep all previous C0--C10 documents. Do not overwrite the historical P3
report or architecture spec.

## Important acceptance interpretation

P3 remains PARTIAL: - A 90:10 and B 70:30 passed at 1,000 active VUs in
two paced repetitions. - C 40:60, prioritized by the P3 architecture,
was not tested in R2. - D 10:90 and hot-cart failed. - The historical H
10:90 zero-think profile failed. - The checkout implementation code did
not change in R2; paced-load passes must not be presented as
checkout-code optimization.

## Evidence and safety

The uploaded source archive contains `.env` and `.env.local`; do not
distribute those files. Rotate credentials if they are real or reused.
`node_modules` is not needed in a future review ZIP.

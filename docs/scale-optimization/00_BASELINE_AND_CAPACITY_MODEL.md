# Baseline and measurement boundary

The live Docker Desktop project is flashsale-rebuild with two healthy API containers, primary, streaming-standby service, ingress, MinIO and two caching edges. The engine reports 12 CPUs and 16,616,992,768 bytes. The baseline runner uses a new project, port and credentials, verifies labels before teardown, captures k6 percentiles and PostgreSQL/Docker samples, and audits stock after load. See results/scale-optimization for backup hashes and mount identities and results/p3-write-scaling/fs-write-scale1m-1121-base-a for the repeat. This workspace is a source directory without Git metadata.

Historical 90% checkout, 200 ms think time, two-item carts:

| VUs | Stage A orders/s | Technical errors | Stage C orders/s | Technical errors |
|---:|---:|---:|---:|---:|
|100|273.23|0.16%|50.19|14.78%|
|500|264.73|15.49%|49.30|74.61%|
|1000|267.39|47.52%|37.60|84.17%|

The earlier 500-VU Stage A sample spent 1,184 ms acquiring a writer connection and 25.53 ms acquiring product locks. Local k6 and Docker share the host. An HTTP timeout alone cannot distinguish generator saturation from API saturation. Raw resource samples, lock counts, pool diagnostics and commit rates must accompany rates. The event and simultaneous-user demand equations appear in report 05.

The new 60-second baseline recorded 305.75, 309.36 and 256.58 confirmed orders/s at 100, 500 and 1,000 VUs, with technical error rates of 0.00%, 2.06% and 49.06%. At 1,000 VUs a throughput plateau coincided with elevated pool wait, database lock wait and TCP refusals. All three stock and order audits passed. The short worker-fault fixture overlapped part of the later ancillary workload; the three heavy baseline tiers had already finished.

The Windows host snapshot recorded an i5-12450HX, 12 logical CPUs, 34.05 GB RAM (14.86 GB available at the sample), and 59.96 GB free on the workspace filesystem. Compose limits are 512 MiB for each PostgreSQL container, 192 MiB per backend and 96 MiB for ingress. Docker CPU percentages use 100% per logical CPU. Process samples contain cumulative k6 CPU seconds, working set and Desktop backend CPU. The baseline alone does not identify the source of every TCP refusal. Report 05 contains the executable demand model and its input assumptions.

## Reproduction

Set the local Docker CLI directory on PATH alongside k6 and Node. From the project root, pass a fresh fs-write-…-a project name and unused loopback port in 18000–18999 to each invocation. The runner selects fixture credentials and rejects reused resource namespaces. Use node tests/final-c3.cjs docker PROJECT PORT MODE. Modes --write-a, --scale-control, --scale-opt and --scale-queue generate the control and burst comparisons. Use --scale-minute-opt, --scale-minute-queue and --scale-minute-backoff for the sustained heavy comparisons. Use --scale-event-{control,opt,queue} for sampled arrivals. --scale-check exercises durable failure cases. --scale-regression and --scale-ui require BRAVE_BIN to point at a local Chromium executable. Each fixture validates its label scope before teardown. The reported run prefix is fs-write-scale1m-1121. Raw summaries and event logs retain every failed gate.

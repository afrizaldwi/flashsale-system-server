# Remaining Issues

- All nine failing cells from the previous 32-trial matrix still exceeded 5% in the final retest. The 100-VU 10:90 control passed; the fixed six-backend 1,000-VU 10:90 trial had 71.76% technical errors and 28 sampled lock waiters. The underlying source of the separate TCP refusals remains unresolved.
- Automatic scale-out at 75% and idle scale-in were verified under controlled CPU work. The operator-driven 2–6–2 lifecycle passed. None of the four earlier heavy-checkout retests requested an automatic resize under the active writer and probe safeguards. The dedicated CPU workload establishes controller behavior in an isolated fixture.
- The 12-VU DR-T02 drill met both timing objectives and left 175 of 303 acknowledged orders missing. The earlier result was 27 of 42 missing. Reconstructing those orders requires an authoritative receipt source and replay policy. Full deployment reconstruction and old-primary failback remain unverified. The recorded timings come from isolated drills.
- The CDN regression run measured 15.29% technical errors for the direct Express arm at 1,000 VUs. All four CDN arms passed; the 1,000-VU CDN arm had 4.41% technical errors.
- The supplied source audit satisfies the required static baseline comparison. Existing legacy data migration retains its separate scope.
- One physical Docker host remains a shared failure domain. The recovery findings apply to the simulated disposable container incidents.

[Performance evidence](C3_PERFORMANCE_AUTOSCALING_FINAL.md) · [Disaster recovery evidence](C4_DISASTER_RECOVERY_FINAL.md) · [CDN evidence](C5_REGRESSION_VERIFICATION.md)

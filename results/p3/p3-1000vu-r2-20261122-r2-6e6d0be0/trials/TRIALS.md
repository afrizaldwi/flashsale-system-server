# Trial catalog

H uses the untouched script’s iteration-level error rate and k6’s elapsed time, which can include graceful completion. For H, refusal and 503 counters cover operation requests and omit login detail. Diagnostic and F rates use all recorded HTTP requests including login. F throughput counts confirmed completions before cutoff divided by the measured interval. The writer audit includes any completions in grace. A diagnostic sample or inline screen is outside H/F acceptance.

| Run | VUs max | Seconds | Requests | Login success / attempts | Technical error | Checkout tries | HTTP 201 / DB | New orders/s | Checkout p95 ms | 1212 | 503 | 202 / 429 / replay | Verdict |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| [F-browsing-1000-131](F-browsing-1000-131/summary.json) | 1000 | 60 | 20245 | 970/998 | 3.84% | 1829 | 1762/1762 | 29.32 | 350.20 | 0 | 0 | 0/0/0 | PASS |
| [F-browsing-1000-137](F-browsing-1000-137/summary.json) | 1000 | 60 | 20209 | 977/977 | 0.00% | 1846 | 1846/1846 | 30.62 | 392.75 | 0 | 0 | 0/0/0 | PASS |
| [F-checkout-heavy-1000-131](F-checkout-heavy-1000-131/summary.json) | 1000 | 60 | 15760 | 1000/1012 | 5.49% | 12508 | 11654/11654 | 190.85 | 1586.00 | 0 | 866 | 0/0/0 | FAIL |
| [F-checkout-heavy-1000-137](F-checkout-heavy-1000-137/summary.json) | 1000 | 60 | 15080 | 1000/1034 | 13.48% | 11884 | 9885/9885 | 160.27 | 1642.00 | 0 | 2033 | 0/0/0 | FAIL |
| [F-hot-1000-131](F-hot-1000-131/summary.json) | 1000 | 60 | 18129 | 999/1003 | 0.40% | 4893 | 4825/4825 | 79.68 | 1594.80 | 0 | 72 | 0/0/0 | FAIL |
| [F-hot-1000-137](F-hot-1000-137/summary.json) | 1000 | 60 | 17069 | 999/1008 | 1.96% | 4571 | 4246/4246 | 70.05 | 1816.00 | 0 | 333 | 0/0/0 | FAIL |
| [F-mixed-10-131](F-mixed-10-131/summary.json) | 10 | 60 | 202 | 10/10 | 0.00% | 58 | 58/58 | 0.97 | 24.30 | 0 | 0 | 0/0/0 | PASS |
| [F-mixed-100-131](F-mixed-100-131/summary.json) | 100 | 60 | 2041 | 100/100 | 0.00% | 542 | 542/542 | 9.03 | 25.00 | 0 | 0 | 0/0/0 | PASS |
| [F-mixed-100-137](F-mixed-100-137/summary.json) | 100 | 60 | 2039 | 100/100 | 0.00% | 539 | 539/539 | 8.98 | 23.20 | 0 | 0 | 0/0/0 | PASS |
| [F-mixed-1000-131](F-mixed-1000-131/summary.json) | 1000 | 60 | 20102 | 999/999 | 0.00% | 5501 | 5501/5501 | 91.68 | 649.00 | 0 | 0 | 0/0/0 | PASS |
| [F-mixed-1000-137](F-mixed-1000-137/summary.json) | 1000 | 60 | 20054 | 999/999 | 0.00% | 5480 | 5480/5480 | 91.32 | 615.05 | 0 | 0 | 0/0/0 | PASS |
| [F-mixed-250-131](F-mixed-250-131/summary.json) | 250 | 60 | 5118 | 250/250 | 0.00% | 1408 | 1408/1408 | 23.47 | 50.00 | 0 | 0 | 0/0/0 | PASS |
| [F-mixed-250-137](F-mixed-250-137/summary.json) | 250 | 60 | 5115 | 250/250 | 0.00% | 1409 | 1409/1409 | 23.47 | 75.00 | 0 | 0 | 0/0/0 | PASS |
| [F-mixed-500-131](F-mixed-500-131/summary.json) | 500 | 60 | 10200 | 499/499 | 0.00% | 2819 | 2819/2819 | 46.98 | 125.10 | 0 | 0 | 0/0/0 | PASS |
| [F-mixed-500-137](F-mixed-500-137/summary.json) | 500 | 60 | 10185 | 499/499 | 0.00% | 2807 | 2807/2807 | 46.78 | 120.70 | 0 | 0 | 0/0/0 | PASS |
| [F-mixed-750-131](F-mixed-750-131/summary.json) | 750 | 60 | 15206 | 750/750 | 0.00% | 4175 | 4175/4175 | 69.53 | 340.00 | 0 | 0 | 0/0/0 | PASS |
| [F-mixed-750-137](F-mixed-750-137/summary.json) | 750 | 60 | 15220 | 750/750 | 0.00% | 4185 | 4185/4185 | 69.70 | 359.00 | 0 | 0 | 0/0/0 | PASS |
| [F-short-smoke](F-short-smoke/summary.json) | 10 | 15 | 68 | 10/10 | 0.00% | 15 | 15/15 | 1.00 | 29.10 | 0 | 0 | 0/0/0 | SMOKE PASS |
| [H-10-131](H-10-131/summary.json) | 10 | 60 | 11091 | 10/10 | 0.00% | 9987 | 9987/9987 | 166.35 | 113.05 | 0 | 0 | 0/0/0 | PASS |
| [H-10-137](H-10-137/summary.json) | 10 | 60 | 11814 | 10/10 | 0.00% | 10621 | 10621/10621 | 176.44 | 131.62 | 0 | 0 | 0/0/0 | PASS |
| [H-100-131](H-100-131/summary.json) | 100 | 60 | 11625 | 100/100 | 0.00% | 10321 | 10321/10321 | 170.47 | 878.22 | 0 | 0 | 0/0/0 | PASS |
| [H-100-137](H-100-137/summary.json) | 100 | 60 | 14049 | 100/100 | 0.00% | 12520 | 12520/12520 | 207.43 | 794.44 | 0 | 0 | 0/0/0 | PASS |
| [H-1000-131](H-1000-131/summary.json) | 1000 | 60 | 75362 | 1000/39131 | 85.47% | 28679 | 7378/7378 | 119.88 | 1683.54 | 4116 | 21299 | 0/0/0 | FAIL |
| [H-1000-137](H-1000-137/summary.json) | 1000 | 60 | 227166 | 807/190651 | 96.88% | 13892 | 5469/5469 | 87.52 | 1728.43 | 20972 | 8423 | 0/0/0 | FAIL |
| [H-250-131](H-250-131/summary.json) | 250 | 60 | 19739 | 250/250 | 0.00% | 17470 | 17470/17470 | 287.42 | 1142.76 | 0 | 0 | 0/0/0 | PASS |
| [H-250-137](H-250-137/summary.json) | 250 | 60 | 19362 | 250/336 | 1.12% | 17052 | 16932/16932 | 277.85 | 1470.55 | 9 | 120 | 0/0/0 | PASS |
| [H-500-131](H-500-131/summary.json) | 500 | 60 | 30336 | 500/9815 | 64.54% | 17435 | 8527/8527 | 138.57 | 1664.53 | 1033 | 8908 | 0/0/0 | FAIL |
| [H-500-137](H-500-137/summary.json) | 500 | 60 | 37014 | 500/580 | 67.37% | 32681 | 9851/9851 | 160.06 | 1605.65 | 15 | 8184 | 0/0/0 | FAIL |
| [H-750-131](H-750-131/summary.json) | 750 | 60 | 42668 | 750/14346 | 75.09% | 24058 | 7572/7572 | 122.96 | 1682.41 | 1396 | 16486 | 0/0/0 | FAIL |
| [H-750-137](H-750-137/summary.json) | 750 | 60 | 66478 | 750/18154 | 85.80% | 41626 | 6727/6727 | 109.33 | 1680.11 | 2008 | 16679 | 0/0/0 | FAIL |
| [catalog-500](catalog-500/summary.json) | 500 | 15 | 23775 | 0/0 | 7.61% | 0 | 0/0 | — | 0.00 | 1809 | 0 | 0/0/0 | DIAGNOSTIC |
| [checkout-500](checkout-500/summary.json) | 500 | 15 | 15141 | 500/9199 | 60.72% | 5942 | 5448/5448 | 333.69 | 1529.00 | 8698 | 494 | 0/0/0 | DIAGNOSTIC |
| [correlated-host-1000](correlated-host-1000/summary.json) | 1000 | 15 | 28408 | 1000/17471 | 77.32% | 8138 | 4495/4495 | 271.94 | 1568.00 | 18212 | 3754 | 0/0/0 | DIAGNOSTIC |
| [diagnostic-1000](diagnostic-1000/summary.json) | 1000 | 15 | 35748 | 992/18154 | 86.05% | 14052 | 3039/3039 | 181.44 | 1609.00 | 18138 | 5144 | 0/0/0 | DIAGNOSTIC |
| [direct-two-500](direct-two-500/summary.json) | 500 | 15 | 7012 | 500/500 | 5.46% | 5851 | 5468/5468 | 339.87 | 1532.00 | 0 | 383 | 0/0/0 | DIAGNOSTIC |
| [distributed-500](distributed-500/summary.json) | 500 | 15 | 17713 | 500/10555 | 65.12% | 5357 | 5031/5031 | 311.47 | 1527.00 | 11208 | 326 | 0/0/0 | DIAGNOSTIC |
| [hot-500](hot-500/summary.json) | 500 | 15 | 11582 | 500/5739 | 69.31% | 4716 | 2516/2516 | 151.99 | 1588.00 | 5827 | 2200 | 0/0/0 | DIAGNOSTIC |
| [ingress-500](ingress-500/summary.json) | 500 | 15 | 12258 | 500/5572 | 46.12% | 5509 | 5494/5494 | 339.33 | 1493.00 | 5639 | 15 | 0/0/0 | DIAGNOSTIC |
| [inline-screen-100-control](inline-screen-100-control/summary.json) | 100 | 15 | 6228 | 100/100 | 0.00% | 5499 | 5499/5499 | 360.93 | 389.41 | 0 | 0 | 0/0/0 | SCREEN |
| [inline-screen-100-inline](inline-screen-100-inline/summary.json) | 100 | 15 | 6668 | 100/100 | 0.00% | 5886 | 5886/5886 | 386.21 | 380.74 | 0 | 0 | 0/0/0 | SCREEN |
| [inline-screen-250-control](inline-screen-250-control/summary.json) | 250 | 15 | 6352 | 250/250 | 0.00% | 5477 | 5477/5477 | 352.22 | 840.44 | 0 | 0 | 0/0/0 | SCREEN |
| [inline-screen-250-inline](inline-screen-250-inline/summary.json) | 250 | 15 | 6844 | 250/250 | 0.00% | 5917 | 5917/5917 | 380.12 | 792.06 | 0 | 0 | 0/0/0 | SCREEN |
| [inline-screen-500-control](inline-screen-500-control/summary.json) | 500 | 15 | 21434 | 500/14104 | 72.65% | 5181 | 5140/5140 | 317.93 | 1506.99 | 1564 | 41 | 0/0/0 | SCREEN |
| [inline-screen-500-inline](inline-screen-500-inline/summary.json) | 500 | 15 | 16232 | 500/9020 | 60.86% | 5571 | 5512/5512 | 342.00 | 1511.92 | 995 | 59 | 0/0/0 | SCREEN |
| [login-only-100-per-second](login-only-100-per-second/summary.json) | 1 | 15 | 1500 | 1500/1500 | 0.00% | 0 | 0/0 | — | 0.00 | 0 | 0 | 0/0/0 | DIAGNOSTIC |
| [login-only-500-per-second](login-only-500-per-second/summary.json) | 13 | 15 | 7501 | 7501/7501 | 0.00% | 0 | 0/0 | — | 0.00 | 0 | 0 | 0/0/0 | DIAGNOSTIC |
| [network-1000](network-1000/summary.json) | 1000 | 15 | 11608 | 1000/1056 | 45.73% | 9471 | 4219/4219 | 254.92 | 1569.00 | 0 | 5308 | 0/0/0 | DIAGNOSTIC |
| [paced-500](paced-500/summary.json) | 500 | 15 | 8639 | 500/2284 | 23.16% | 5521 | 5521/5521 | 341.91 | 415.00 | 2001 | 0 | 0/0/0 | DIAGNOSTIC |
| [passive-control-1000](passive-control-1000/summary.json) | 1000 | 15 | 43217 | 989/31862 | 86.23% | 7058 | 4135/4135 | 250.01 | 1585.15 | 33819 | 3445 | 0/0/0 | DIAGNOSTIC |
| [passive-control-500](passive-control-500/summary.json) | 500 | 15 | 12730 | 500/6412 | 56.32% | 5100 | 4488/4488 | 278.38 | 1556.00 | 6557 | 612 | 0/0/0 | DIAGNOSTIC |
| [passive-off-1000](passive-off-1000/summary.json) | 1000 | 15 | 44018 | 985/32627 | 85.94% | 7040 | 4374/4374 | 265.24 | 1564.00 | 34655 | 3171 | 0/0/0 | DIAGNOSTIC |
| [passive-off-500](passive-off-500/summary.json) | 500 | 15 | 18972 | 500/11733 | 66.13% | 5363 | 5335/5335 | 329.28 | 1509.00 | 12519 | 28 | 0/0/0 | DIAGNOSTIC |
| [preauthenticated-500](preauthenticated-500/summary.json) | 500 | 15 | 6665 | 500/500 | 0.59% | 6165 | 6126/6126 | 253.13 | 1504.00 | 0 | 39 | 0/0/0 | DIAGNOSTIC |
| [short-H-100](short-H-100/summary.json) | 100 | 10 | 4451 | 100/100 | 0.00% | 3901 | 3901/3901 | 381.32 | 343.10 | 0 | 0 | 0/0/0 | DIAGNOSTIC |
| [short-H-250](short-H-250/summary.json) | 250 | 10 | 5059 | 250/796 | 12.81% | 3777 | 3777/3777 | 356.30 | 825.03 | 70 | 0 | 0/0/0 | DIAGNOSTIC |
| [short-H-500](short-H-500/summary.json) | 500 | 10 | 14958 | 500/9642 | 70.67% | 3851 | 3800/3800 | 334.56 | 1505.81 | 1024 | 51 | 0/0/0 | DIAGNOSTIC |

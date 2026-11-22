# R4 matched performance comparison

The two fixtures used the same application image and logical data, two starting backend replicas, one private k6 generator placement, 1,024 MiB of database memory, and 60-second measured windows. The comparison alternated the order of control and escrow by seed. Each row gives the range across measured repetitions.

| Profile | VUs | Architecture | Repeats meeting gates | Confirmed orders/s | Technical errors | Checkout p95 ms | Checkout p99 ms | Confirmation |
| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A-standard | 100 | control | 2/2 | 3.1 | 0.0% | 29.0–32.8 | 83.5–473.0 | 100.0% |
| A-standard | 100 | escrow | 2/2 | 3.1 | 0.0% | 45.8–48.4 | 276.4–440.0 | 100.0% |
| A-standard | 500 | control | 2/2 | 15.6 | 0.0% | 33.3–37.3 | 1,735.7–2,217.7 | 100.0% |
| A-standard | 500 | escrow | 2/2 | 15.6 | 0.0% | 101.4–125.6 | 1,771.0–2,212.1 | 100.0% |
| A-standard | 1000 | control | 1/2 | 29.5–31.2 | 0.0%–5.5% | 88.0–120.0 | 1,720.0–1,962.0 | 94.7%–100.0% |
| A-standard | 1000 | escrow | 1/2 | 29.2–31.0 | 0.0%–5.1% | 255.8–404.5 | 1,723.4–1,964.4 | 93.9%–99.9% |
| C-standard | 100 | control | 2/2 | 18.5–18.6 | 0.0% | 28.0–29.5 | 403.2–1,056.8 | 100.0% |
| C-standard | 100 | escrow | 2/2 | 18.5 | 0.0% | 38.4–43.0 | 411.8–1,072.8 | 99.9% |
| C-standard | 500 | control | 2/2 | 92.3–92.5 | 0.0% | 65.0–105.0 | 1,518.5–1,533.0 | 99.6%–100.0% |
| C-standard | 500 | escrow | 2/2 | 92.1–92.5 | 0.0% | 97.3–185.0 | 1,532.2–1,606.6 | 99.9%–100.0% |
| C-standard | 1000 | control | 1/2 | 173.3–183.9 | 0.0%–5.1% | 235.0–387.0 | 1,499.3–1,523.5 | 94.5%–99.8% |
| C-standard | 1000 | escrow | 1/2 | 173.2–183.2 | 0.0%–4.4% | 480.2–483.8 | 1,564.2–1,603.4 | 94.6%–99.9% |
| C-hot | 100 | control | 2/2 | 18.5–18.6 | 0.0% | 30.0–32.0 | 405.2–1,057.4 | 99.9%–100.0% |
| C-hot | 100 | escrow | 2/2 | 18.5 | 0.0% | 48.5–61.9 | 410.9–1,079.7 | 99.6%–99.7% |
| C-hot | 500 | control | 1/2 | 57.1–87.3 | 0.0%–9.4% | 938.8–1,933.3 | 1,777.6–5,071.1 | 81.0%–99.1% |
| C-hot | 500 | escrow | 0/2 | 57.4–64.1 | 7.4%–11.7% | 2,033.4–2,301.0 | 2,995.3–3,415.5 | 76.0%–84.1% |
| C-hot | 1000 | control | 0/2 | 45.7–59.9 | 29.5%–34.7% | 1,964.7–2,019.1 | 4,623.7–5,345.7 | 34.0%–43.9% |
| C-hot | 1000 | escrow | 0/2 | 59.7–66.0 | 28.1%–33.6% | 2,151.5–2,604.4 | 4,036.8–4,163.9 | 40.8%–45.2% |
| C-hot-skew | 100 | control | 1/2 | 17.1–18.3 | 0.0%–0.7% | 250.5–1,713.2 | 1,130.0–3,522.2 | 98.9%–99.9% |
| C-hot-skew | 100 | escrow | 2/2 | 18.2 | 0.0% | 360.0–378.0 | 1,103.7–1,595.2 | 99.8%–100.0% |
| C-hot-skew | 500 | control | 0/2 | 60.6–64.4 | 4.7%–8.9% | 1,820.8–1,899.5 | 4,132.3–4,292.8 | 83.3%–89.3% |
| C-hot-skew | 500 | escrow | 0/2 | 49.8–52.2 | 15.9%–18.0% | 2,082.0–2,084.3 | 3,007.4–3,705.3 | 65.5%–68.7% |
| C-hot-skew | 1000 | control | 0/2 | 51.7–81.6 | 20.2%–32.3% | 1,924.0–1,938.5 | 4,921.5–5,294.3 | 38.2%–60.4% |
| C-hot-skew | 1000 | escrow | 0/2 | 58.7–60.6 | 30.6%–31.5% | 2,195.5–2,409.8 | 4,110.4–4,201.4 | 40.1%–41.3% |
| H-strict | 100 | control | 0/2 | 118.8–173.9 | 0.3%–1.0% | 1,018.8–1,406.5 | 1,471.7–1,615.6 | 97.7%–98.8% |
| H-strict | 100 | escrow | 0/2 | 112.5–114.8 | 1.3%–1.4% | 1,583.8–1,590.1 | 1,862.2–1,955.9 | 97.0%–97.1% |
| H-strict | 500 | control | 0/2 | 109.9–120.4 | 51.5%–57.1% | 1,696.2–1,748.3 | 1,916.4–1,989.1 | 35.4%–40.1% |
| H-strict | 500 | escrow | 0/2 | 51.0–64.3 | 67.1%–72.3% | 2,350.6–2,714.1 | 3,138.5–3,299.7 | 18.5%–22.6% |
| H-strict | 1000 | control | 0/2 | 227.3–265.0 | 50.1%–56.5% | 1,583.7–1,588.3 | 1,676.2–1,689.8 | 36.6%–42.7% |
| H-strict | 1000 | escrow | 0/2 | 252.7–253.1 | 52.7%–53.3% | 1,674.9–1,700.4 | 1,906.5–2,062.7 | 39.2%–39.3% |

No candidate C workload met the two-seed criteria for a third repetition. The measured results show no qualifying repeatable escrow gain.

Strict H is the zero-think saturation profile. Measured throughput counts only confirmations before the cutoff. The audited database totals cover committed work during the entire arm, including graceful completion. Full-flow error accounting includes login failures, and the report lists 202, 429 and business outcomes separately in the raw metrics.

The charts show one point per measured repetition. The dashed lines mark the technical error and checkout p95 limits. Chart scales vary by profile.

[Paired deltas, distributions, catalog and resource samples](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/diagnostics/R25-verified-comparisons.json) · [Measured CSV](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/plots/R25-verified-comparisons.csv) · [Confirmed orders](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/plots/R25-confirmed-orders.png) · [Checkout p95](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/plots/R25-checkout-p95.png) · [Technical errors](../../results/p3/p3-database-scalability-r4-20261122-f4a91c2e/plots/R25-technical-error.png)

# P3 error attribution

| Boundary | Direct evidence | Interpretation |
|---|---|---|
| Windows host to published ingress | Strict H sent 55,127 HTTP attempts. Nginx logged 27,823. The difference exactly matched 27,304 k6 TCP dial refusals, including 24,479 demo logins. The first refusal occurred during login. | The observed refusal burst stopped before Nginx. The Windows forwarding or listener component was outside the trace. |
| Entered Nginx, then ended at the client | Strict H had 19 catalog timeouts and 19 Nginx 499 responses. The paced placement arms had zero client timeouts. | The counts distinguish this behavior from a refused dial. |
| HTTP gateway | One checkout 502 in the paced Windows arm also appeared in the Nginx access count. Its sampled upstream and error signatures supplied no finer classification. Both paced arms had zero 504s. | A separate gateway response reached the client. |
| API to PostgreSQL client pool | Both paced C arms produced DB 503s. All 2,808 Windows and 2,842 private-network responses carried the pool acquisition timeout reason. Strict H logged 19,034 checkout acquisition failures and 19,034 checkout 503 responses. | Bypassing Windows publishing still reproduced the application-side capacity limit. |
| PostgreSQL transaction | In private concentrated C, the sample within 0.3 seconds of the first DB 503 showed nine blocked locks. Product-lock query p95 reached 143 ms, transaction occupancy p95 154 ms and the acquisition queue 136. The private paced placement recorded 103 lock-wait observations with a peak of 11 sampled client connections. | Tuple and transaction-ID lock contention holds writer connections longer. The direct HTTP 503 failure happens during acquisition, before the affected request begins its SQL transaction. |

The five-connection and ten-connection arms used the same 1,500 ms acquisition deadline, 2,000 ms lock timeout and 3,000 ms statement timeout. The larger pool increased sampled lock waits and p95 at 1,000 VUs, even with PostgreSQL connection headroom. Guarded SQL removed one success-path round trip and helped 500-VU repetitions. Its two 1,000-VU repetitions still failed latency and confirmation ratio. Business responses such as SOLD_OUT and USER_LIMIT remain separate from technical failures.

The accepted paced trials and the strict diagnostic use separate request policies and gates. The paced placement pair had zero dial refusals in either arm. The R2 archived matched transport diagnostic also recorded the host-boundary effect and provides the private-network comparison for that earlier high-refusal event.

[Writer evidence](R12.md) · [Candidate trials](R13.md) · [Placement and strict control](R14.md) · [Archived R2 attribution](../Revisi_P3_R2_2026-11-22/evidence/diagnostics/ERROR_ATTRIBUTION.md)

'use strict';
const fs = require('node:fs');
const path = require('node:path');
const prefix=process.argv[2];
if (!/^fs-write-[a-z0-9-]+$/.test(prefix||'')) throw Error('Provide the common fixture name prefix');
const out='results/scale-optimization';
const readLines=file=>fs.readFileSync(file,'utf8').trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
const p95=a=>a.length?a.slice().sort((x,y)=>x-y)[Math.ceil(a.length*.95)-1]:null;
const fmt=x=>x==null?'—':Number(x).toFixed(2);
const details=[];
for (const arm of ['base','control','opt','queue','minute-opt','minute-queue','minute-backoff',
  'event-control','event-opt','event-queue','eventfix-opt','eventfix-queue']) {
  const dir=path.join('results/p3-write-scaling',prefix+'-'+arm+'-a');
  const events=readLines(path.join(dir,'events.ndjson'));
  if(!events.some(e=>e.event==='teardown' && !e.containers && !e.volumes && !e.networks)) throw Error('Incomplete '+arm);
  for (const e of events.filter(e=>e.event==='load_finish')) {
    const k=JSON.parse(fs.readFileSync(path.join(dir,e.name+'.json'))).metrics;
    const frames=events.filter(r=>r.event==='resource_sample' && r.name===e.name);
    const queue=events.find(r=>r.event==='queue_finish' && r.name===e.name);
    const profile=readLines(path.join(dir,e.name+'-writer.ndjson')).filter(r=>r.event==='checkout_profile')
      .flatMap(r=>r.samples).filter(r=>['created','CONFIRMED'].includes(r.outcome));
    const trend=name=>k[name] && ['med','p(95)','p(99)'].map(p=>k[name][p]);
    details.push({arm,trial:e.name,http:e.throughput,technical:e.errors*100,commits:e.commitsPerSecond,
      orders:Number(e.audit.orders),technicalCount:k.technical_error.passes,technicalDenominator:k.technical_error.passes+k.technical_error.fails,
      acceptanceRate:k.checkout_accepted?.rate||0,receivedTicketRate:k.submission_ms ? k.checkout_accepted.rate+k.waiting_tickets.rate:null,
      admissionReject:k.throttles.count,business:k.business_rejections.count,transportTimeouts:e.transportTimeouts,refusals:e.refusals,
      http503:e.http503,checkoutMs:trend('http_req_duration{operation:checkout}'),httpMs:trend('http_req_duration'),
      submissionErrorPct:k.checkout_submission_error ? 100*k.checkout_submission_error.value:null,submissionMs:trend('submission_ms'),queue,resourceSamples:frames.map(r=>({host:r.host,writer:r.stats.find(c=>c.Name.endsWith('-db-primary-1')),
      lockWaiters:r.writer.locks,io:r.writer.dbIo,queue:r.queue})),audit:e.audit,profileCount:profile.length,
      poolP95:p95(profile.map(s=>s.phases.pool)),lockQueryP95:p95(profile.map(s=>s.phases.productLocks)),
      txP95:p95(profile.map(s=>s.totalMs-s.phases.pool-(s.phases.canonicalize||0)))});
  }
}
fs.writeFileSync(path.join(out,'benchmark-details.json'),JSON.stringify(details,null,2));
const intro=`# Local performance validation

Fresh fixtures used the same ingress, two backends, one primary with standby, seeded stock, two-item cross carts and 200 ms think time. The baseline arm used the historical 60-second script. The three short engineering arms used 15-second holds to screen five levels and repeated the 1,000-VU heavy workload. They are short burst tests. Hot and uniform arms each use one item per cart. The minute arms repeat the 1,000-VU heavy workload for 60 seconds. Minute-backoff waits 1–2 additional seconds after overload and changes offered traffic. The optional event-arrival profile uses a scaled triangular wave; EVENT_VISITORS, EVENT_SECONDS, EVENT_SAMPLE, EVENT_PEAK_FACTOR and REQUESTS_PER_VISITOR control its integral and peak. Each arrival run targeted 300 scaled visitor sessions with two requests each. The original opt-in cache runs exposed a handler parameter error and produced catalog failures. Both corrected runs verified live HIT headers and returned zero technical errors. The largest physical test used 1,000 VUs.

The technical gate is <5% of observed HTTP outcomes. Intentional 429 and documented business rejections are counted separately. The queue target is at most five seconds from durable admission to worker start, including the maximum. Waiting-room time is additional. Browser-equivalent async polling adds HTTP requests to the denominator. Compare committed orders/s, admission rejections and terminal status together. Sync rates use unique HTTP 201 receipts over k6 elapsed time. Queue rates use DB commits during the first 15 seconds (60 for minute arms) from the first recorded ticket; late finishes appear in the terminal count. These observation windows and closed-loop client behavior limit direct throughput comparisons.

| Arm | Trial | HTTP/s | Technical % | Committed/s | Final orders | Admission 429 | Business 409 | Checkout API p95 ms |
|---|---|---:|---:|---:|---:|---:|---:|---:|`;
const rows=details.map(r=>[r.arm,r.trial,fmt(r.http),fmt(r.technical),fmt(r.commits),r.orders,r.admissionReject,r.business,fmt(r.checkoutMs?.[1])]);
const table=rows=>rows.map(c=>'| '+c.join(' | ')+' |').join('\n');
const qRows=details.filter(r=>r.queue).map(r=>{const q=r.queue;return [r.arm+'/'+r.trial,fmt(r.acceptanceRate),fmt(q.enqueuedFirst60s!=null?q.enqueuedFirst60s/60:q.enqueuedFirst15s/15),fmt(r.submissionErrorPct),q.enqueued,q.confirmed,q.rejected,q.expired,q.dead,q.missing,
  q.queueSeconds.map(fmt).join(' / '),q.processingSeconds.map(fmt).join(' / '),fmt(q.roomSeconds[3]),
  Math.max(0,...r.resourceSamples.map(s=>s.queue?.depth||0)),fmt(Math.max(0,...r.resourceSamples.map(s=>s.queue?.oldestSeconds||0)))];});
const appendix=`
Queue enqueued and terminal totals include drain. 202/s covers immediate PENDING replies. Later admissions from the waiting room also count in durable enqueue totals. Each client ticket is cross-checked against stored keys. Oldest age and depth are sampled; a peak between samples can be higher. The dwell maxima include every completed command.

| Trial | HTTP 202/s | DB enqueue/s | Submission errors % | Enqueued | Confirmed | Rejected | Expired | Dead | Missing tickets | Queue p50/p95/p99/max s | Processing p50/p95/p99/max s | Max room s | Sample peak depth | Sample max oldest s |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|---:|---:|---:|`;
const hostTable=details.filter(r=>['checkout-1000','repeat-1000','hot-1000','uniform-1000'].includes(r.trial)).map(r=>{
 const last=r.resourceSamples.at(-1);
 return [r.arm,r.trial,r.profileCount,fmt(r.poolP95),fmt(r.lockQueryP95),fmt(r.txP95),last?.lockWaiters,last?.writer?.CPUPerc,last?.writer?.MemUsage,last?.writer?.BlockIO,r.refusals,r.http503];
});
const resource=`
| Arm | Trial | Profile samples | Pool p95 ms | Product-lock query p95 ms | Sample transaction p95 ms | Last lock waiters | Last DB CPU | DB memory | Cumulative DB block I/O | TCP refusals | HTTP 503 |
|---|---|---:|---:|---:|---:|---:|---:|---|---|---:|---:|`;
fs.writeFileSync('docs/scale-optimization/04_LOCAL_BENCHMARKS.md',[intro+'\n'+table(rows),appendix+'\n'+table(qRows),resource+'\n'+table(hostTable),
'Each load ended with a database inventory audit. Full API percentiles, business outcomes, retries, queue age, generator logs and container samples are in [benchmark details](../../results/scale-optimization/benchmark-details.json) and the per-fixture events, k6 JSON and writer NDJSON under results/p3-write-scaling/'+prefix+'-*-a. PostgreSQL block I/O counters are cumulative. The product-lock query includes its round trip. Sample transaction duration excludes the pool and includes commit.'].join('\n\n')+'\n');


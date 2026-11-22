import http from 'k6/http';
import exec from 'k6/execution';
import { sleep } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';
const base = __ENV.BASE_URL;
if (!/^http:\/\/127\.0\.0\.1:18\d{3}$/.test(base)) throw Error('Use disposable loopback fixture');
const counter = name => new Counter(name);
const commits = counter('checkout_commits'), accepted=counter('checkout_accepted'), waiting=counter('waiting_tickets');
const throttle=counter('throttles'), business=counter('business_rejections');
const errors=new Rate('technical_error'), refused=counter('transport_connection_refused'),timeout=counter('transport_timeouts'), unavailable=counter('service_unavailable_errors');
const enqueueLatency=new Trend('submission_ms',true);
const submissionErrors=new Rate('checkout_submission_error');
function trafficScenario() {
  if (__ENV.EVENT_PROFILE !== 'yes') return {executor:'constant-vus',vus:Number(__ENV.VUS),duration:__ENV.DURATION,gracefulStop:'5s'};
  const seconds=Number(__ENV.EVENT_SECONDS || 3600);
  const visitors=Number(__ENV.EVENT_VISITORS || 1000000);
  const sample=Number(__ENV.EVENT_SAMPLE || 0.001);
  const peak=Number(__ENV.EVENT_PEAK_FACTOR || 3);
  if (!(sample>0 && sample<=1 && peak>=2 && visitors>0 && seconds>=10)) throw Error('Invalid event profile');
  const half=Math.round(seconds/peak);
  const top=Math.round(visitors*sample/half);
  if(half<1 || top<1 || top>1000) throw Error('Adjust sample or duration for local fixture');
  const idle=seconds-2*half;
  return {executor:'ramping-arrival-rate',startRate:0,timeUnit:'1s',preAllocatedVUs:25,maxVUs:1000,
    stages:[{duration:half+'s',target:top},{duration:half+'s',target:0},...(idle>0?[{duration:idle+'s',target:0}]:[])],gracefulStop:'5s'};
}
export const options={noCookiesReset:true,scenarios:{traffic:trafficScenario()},
 summaryTrendStats:['med','p(95)','p(99)','max'],thresholds:{technical_error:['rate<0.05'],'http_req_duration{operation:catalog}':['p(95)>=0'],'http_req_duration{operation:checkout}':['p(95)>=0']}};
function measure(r,ok) {
  errors.add(!ok); refused.add(Number(r.error_code===1212)); timeout.add(Number(r.error_code===1050 || r.error_code===1211)); unavailable.add(Number(r.status===503));
}
function visit() {
  const vu=exec.vu.idInTest;
  const read=Math.random()*100<Number(__ENV.READ_PERCENT);
  if(read) {
    const r=http.get(base+'/api/products',{headers:__ENV.EVENT_PROFILE==='yes'?{Prefer:'catalog-cache=250'}:{},tags:{operation:'catalog'},timeout:'10s'});
    measure(r,r.status===200);
  } else {
    const key=crypto.randomUUID();
    const hot=__ENV.CART_PROFILE==='hot' && Math.random()*100<Number(__ENV.HOT_PERCENT || 100);
    const ids=hot?[1]:__ENV.CART_PROFILE==='balanced'?[1+vu%8]:[1+vu%8,1+(vu+3)%8];
    const body={user_id:1000+vu%1000,payment_method:'QRIS',items:ids.map(product_id=>({product_id,quantity:1}))};
    if(!http.cookieJar().cookiesForURL(base).flash_demo){
      const login=http.post(base+'/api/session/demo-login',JSON.stringify({user_id:body.user_id}),{headers:{'Content-Type':'application/json'},tags:{operation:'login'}});
      if(login.status!==200){measure(login,false);return}
    }
    let r=http.post(base+'/api/flashsale/checkout',JSON.stringify(body),{headers:{'Content-Type':'application/json','Idempotency-Key':key},tags:{operation:'checkout'},timeout:'10s'});
    let v; try {v=r.json();} catch {v={};}
    submissionErrors.add(!(r.status===429 || [200,201,202].includes(r.status) &&
      (v.order?.status==='CONFIRMED' || ['WAITING','PENDING'].includes(v.state)) ||
      r.status===409 && ['SOLD_OUT','SALE_CLOSED','USER_LIMIT'].includes(v.code)));
    if (__ENV.SCALE_QUEUE==='yes' && ['WAITING','PENDING'].includes(v.state)) {
      console.log(JSON.stringify({key,state:v.state}));
    }
    enqueueLatency.add(r.timings.duration);
    accepted.add(Number(r.status===202 && v.state==='PENDING')); waiting.add(Number(v.state==='WAITING'));
    throttle.add(Number(r.status===429)); commits.add(Number(r.status===201 && v.order?.status==='CONFIRMED'));
    if (r.status===429 && __ENV.SCALE_CLIENT_BACKOFF==='yes') sleep(Number(r.headers['Retry-After'] || 1)+Math.random());
    const deadline=Date.now()+60000;
    while (['WAITING','PENDING'].includes(v.state) && r.status<300 && Date.now()<deadline) {
      measure(r,true); sleep(0.5+Math.random()*0.75);
      r=http.get(base+'/api/flashsale/tickets/'+key,{headers:{'X-Ticket-Token':v.token},tags:{operation:'status'},timeout:'10s'});
      try {v=r.json();} catch {v={};}
    }
    const rejected=r.status===409 && ['SOLD_OUT','SALE_CLOSED','USER_LIMIT'].includes(v.code);
    business.add(Number(rejected));
    measure(r,!!(v.order?.status==='CONFIRMED' || rejected || r.status===429 || v.state==='EXPIRED'));
  }
  sleep(0.2);
}
export default function() {
  const steps=__ENV.EVENT_PROFILE==='yes' ? Number(__ENV.REQUESTS_PER_VISITOR || 1) : 1;
  if(!Number.isInteger(steps) || steps<1 || steps>1000) throw Error('Invalid requests per visitor');
  for(let i=0;i<steps;i++) visit();
}


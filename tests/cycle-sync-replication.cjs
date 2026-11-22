'use strict';
const {execFileSync}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const assert=require('node:assert/strict');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const project=process.env.COMPOSE_PROJECT_NAME;
assert(/^fs-cycle-[a-f0-9]{8}$/.test(project));
function docker(...args){return execFileSync('docker',args,{encoding:'utf8'}).trim()}
function one(service){
  const ids=docker('ps','-q','--filter','label=com.docker.compose.project='+project,'--filter','label=com.docker.compose.service='+service);
  assert(/^[0-9a-f]{12}$/.test(ids));return ids;
}
const writer=one('db-primary'), standby=one('db-standby'), ingress=one('nginx-ingress');
const network=project+'_db';
const projects=JSON.parse(docker('network','inspect',network))[0].Labels;
assert.equal(projects['com.docker.compose.project'],project);
const endpoint=docker('port',ingress,'80/tcp');
assert.match(endpoint,/^127\.0\.0\.1:\d+$/);
const base='http://'+endpoint+'/api/';
const sql=statement=>docker('exec',writer,'psql','-XAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','flashsale_db','-c',statement);
const report=(event,data)=>console.log(JSON.stringify({event,...data}));
async function run(){
  const login=await fetch(base+'session/demo-login',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"user_id":1}'});
  assert.equal(login.status,200);
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const buy=async(key,timeout=5000)=>{
    const start=performance.now();
    try{
      const r=await fetch(base+'flashsale/checkout',{method:'POST',signal:AbortSignal.timeout(timeout),
        headers:{Cookie:cookie,'Content-Type':'application/json','Idempotency-Key':key},
        body:'{"payment_method":"QRIS","items":[{"product_id":1,"quantity":1},{"product_id":2,"quantity":1}]}'});
      return {status:r.status,ms:performance.now()-start};
    }catch(e){return {status:0,error:e.name,ms:performance.now()-start}}
  };
  async function series(mode){
    const attempts=[];
    for(let i=0;i<12;i++){const v=await buy(randomUUID());assert.equal(v.status,201);attempts.push(v.ms)}
    attempts.sort((a,b)=>a-b);report('latency',{mode,n:12,p50:attempts[5],max:attempts.at(-1),sequentialCps:12000/attempts.reduce((a,b)=>a+b,0)});
  }
  async function syncReady(){
    for(let n=0;n<40;n++){
      if(sql("SELECT sync_state FROM pg_stat_replication WHERE application_name='r1'")==='sync')return;
      await sleep(250);
    }
    throw Error('r1 did not reach sync state');
  }
  await series('asynchronous');
  try{
    sql("ALTER SYSTEM SET synchronous_standby_names = 'FIRST 1 (r1)'");
    sql("ALTER SYSTEM SET synchronous_commit = 'remote_apply'");
    sql('SELECT pg_reload_conf()');
    await syncReady();await series('synchronous remote_apply');
    for(const fault of ['standby-stop','network-disconnect']){
      const key=randomUUID();
      if(fault==='standby-stop') docker('stop',standby);else docker('network','disconnect',network,standby);
      try{const result=await buy(key,1250);report('partition',{fault,...result});assert.equal(result.status,0)}
      finally{if(fault==='standby-stop')docker('start',standby);else docker('network','connect','--alias','db-standby',network,standby)}
      await syncReady();const retry=await buy(key);report('resolved',{fault,...retry});assert.equal(retry.status,200);
    }
  }finally{
    sql('ALTER SYSTEM RESET synchronous_standby_names');sql('ALTER SYSTEM RESET synchronous_commit');sql('SELECT pg_reload_conf()');
  }
  docker('stop',ingress);
  try{const result=await buy(randomUUID(),1500);assert.equal(result.status,0);report('ingress_outage',result)}
  finally{docker('start',ingress)}
  for(let i=0;i<20;i++){const r=await fetch(base+'live').catch(()=>null);if(r?.ok){report('ingress_restored',{status:r.status});return}await sleep(300)}
  throw Error('Ingress did not recover');
}
run().catch(e=>{console.error(e.message);process.exitCode=1});

const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const project=process.env.COMPOSE_PROJECT_NAME;
assert.match(project,/^fs-cycle-[a-f0-9]{8}$/);
function docker(...args){return execFileSync('docker',args,{encoding:'utf8'}).trim()}
function ids(service){
  const result=docker('ps','-q','--filter','label=com.docker.compose.project='+project,'--filter','label=com.docker.compose.service='+service);
  assert.ok(result);
  return result.split(/\s+/);
}
async function run(){
  const ingress=ids('nginx-ingress')[0];
  const port=docker('port',ingress,'80/tcp');
  assert.match(port,/^127\.0\.0\.1:\d+$/);
  const url='http://'+port;
  const request=(path,options)=>fetch(url+'/api/'+path,options);
  const json=(body)=>({method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
  const login=()=>request('session/demo-login',json({user_id:1}));
  assert.equal((await request('session/demo-login',json({user_id:999}))).status,400);
  const response=await login();
  assert.equal(response.status,200);
  const header=response.headers.get('set-cookie');
  for(const attr of ['HttpOnly','Path=/','SameSite=Lax','Max-Age=']) assert.ok(header.includes(attr));
  const headers={cookie:header.split(';')[0]};
  assert.equal((await request('session/me',{headers:{cookie:'flash_demo='+'0'.repeat(64)}})).status,401);
  const wrongBuyer=json({user_id:2,payment_method:'QRIS',items:[{product_id:1,quantity:1}]});
  wrongBuyer.headers.cookie=headers.cookie;
  assert.equal((await request('flashsale/checkout',wrongBuyer)).status,403);
  const badAddress=json({user_id:1,address_id:'buyer-2',payment_method:'QRIS',items:[{product_id:1,quantity:1}]});
  badAddress.headers.cookie=headers.cookie;
  badAddress.headers['Idempotency-Key']=require('node:crypto').randomUUID();
  assert.equal((await request('flashsale/checkout',badAddress)).status,400);
  const seen=new Set();
  for(let n=0;n<24 && seen.size<2;n++){
    const r=await request('session/me',{headers});
    assert.equal((await r.json()).id,1);
    seen.add(r.headers.get('x-backend-id'));
  }
  assert.equal(seen.size,2);
  const lost=ids('backend').find(id=>id===response.headers.get('x-backend-id'));
  assert.ok(lost);
  docker('stop',lost);
  try {
    let recovered=false;
    for(let n=0;n<10 && !recovered;n++){
      const r=await request('session/me',{headers});
      recovered=r.ok && r.headers.get('x-backend-id')!==lost && (await r.json()).id===1;
      if(!recovered) await new Promise(resolve=>setTimeout(resolve,500));
    }
    assert.ok(recovered);
  } finally {docker('start',lost)}
  console.log('PASS login, cookie attributes, same identity on two replicas, ingress after login backend stopped');
  assert.equal((await request('flashsale/orders?user_id=2',{headers})).status,403);
  assert.equal((await request('session/logout',{method:'POST',headers})).status,204);
  const revokedBy=new Set();
  for(let n=0;n<30 && revokedBy.size<2;n++){
    const result=await request('session/me',{headers});
    if(result.status===401) revokedBy.add(result.headers.get('x-backend-id'));
    else assert.ok(result.status>=500);
    if(revokedBy.size<2) await new Promise(done=>setTimeout(done,200));
  }
  assert.equal(revokedBy.size,2);
  const expiring=(await login()).headers.get('set-cookie').split(';')[0];
  const hashed=require('node:crypto').createHash('sha256').update(expiring.split('=')[1]).digest('hex');
  const storeId=ids('redis-session')[0];
  assert.equal(docker('exec',storeId,'redis-cli','expire','demo:session:'+hashed,'1'),'1');
  await new Promise(resolve=>setTimeout(resolve,1150));
  assert.equal((await request('session/me',{headers:{cookie:expiring}})).status,401);
  console.log('PASS unknown cookie, TTL expiry, checkout identity and address validation');
  const active={cookie:(await login()).headers.get('set-cookie').split(';')[0]};
  const redis=ids('redis-session')[0];
  const before=await (await request('stats')).json();
  docker('stop',redis);
  try{
    assert.equal((await request('flashsale/orders',{headers:active})).status,503);
    assert.equal((await request('live')).status,200);
  }finally{docker('start',redis)}
  assert.deepEqual(await (await request('stats')).json(),before);
  console.log('PASS buyer scope, logout revocation, Redis outage isolation and process liveness');
}
run().catch(e=>{console.error(e.message);process.exitCode=1});

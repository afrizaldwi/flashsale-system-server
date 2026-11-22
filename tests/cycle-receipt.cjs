'use strict';
const assert = require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const project=process.env.COMPOSE_PROJECT_NAME;
assert.match(project,/^fs-cycle-[a-f0-9]{8}$/);
function docker(...args){return execFileSync('docker',args,{encoding:'utf8'}).trim()}
function service(name){
  const id=docker('ps','-q','--filter','label=com.docker.compose.project='+project,'--filter','label=com.docker.compose.service='+name);
  assert.match(id,/^[a-f0-9]{12}$/);return id;
}
async function run(){
  const port=docker('port',service('nginx-ingress'),'80/tcp');assert.match(port,/^127\.0\.0\.1:\d+$/);
  const base='http://'+port+'/api/';
  const db=service('db-primary');
  const sql=query=>docker('exec',db,'psql','-XAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','flashsale_db','-c',query);
  const options=(body,headers={})=>({method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
  async function login(id){
    const r=await fetch(base+'session/demo-login',options({user_id:id}));
    assert.equal(r.status,200);return r.headers.get('set-cookie').split(';')[0];
  }
  const user=await login(1001),other=await login(1002);
  const key=randomUUID();
  const headers={Cookie:user,'Idempotency-Key':key};
  const oldAddress=sql('SELECT default_address FROM users WHERE id=1001');
  assert.equal(oldAddress,'Synthetic test address');
  const cart={items:[{product_id:3,quantity:1},{product_id:4,quantity:1}],payment_method:'QRIS',address_id:'default',
    delivery_address:'Injected fixture address',total_amount:'0.01',payment_simulation:'CLIENT_VALUE'};
  const post=()=>fetch(base+'flashsale/checkout',options(cart,headers));
  const r=await post();assert.equal(r.status,201);const order=(await r.json()).order;
  const cents=s=>BigInt(s.replace('.',''));
  assert.equal(cents(order.total_amount),order.items.reduce((sum,line)=>sum+cents(line.unit_price)*BigInt(line.quantity),0n));
  assert.equal(order.delivery_address,oldAddress);assert.equal(order.payment_simulation,'SIMULATED_PAID');
  assert.equal((await fetch(base+'flashsale/orders/'+key,{headers:{Cookie:other}})).status,404);
  const history=await (await fetch(base+'flashsale/orders',{headers:{Cookie:other}})).json();
  assert(history.every(o=>o.user_id===1002));
  try{
    sql("UPDATE users SET default_address='Alternate synthetic address' WHERE id=1001");
    const replay=await post();assert.equal(replay.status,200);assert.deepEqual((await replay.json()).order,order);
    const detail=await (await fetch(base+'flashsale/orders/'+key,{headers:{Cookie:user}})).json();
    assert.deepEqual(detail.order,order);
  }finally{sql("UPDATE users SET default_address='Synthetic test address' WHERE id=1001")}
  assert.equal(sql("SELECT count(*) FROM orders WHERE idempotency_key='"+key+"'"),'1');
  console.log('PASS authoritative total, address and simulation; scoped history and detail; immutable snapshot after address edit; single replayed payment');
}
run().catch(error=>{console.error(error.code||error.name);process.exitCode=1});

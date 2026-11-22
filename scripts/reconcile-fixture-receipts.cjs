'use strict';
// Executed inside the labelled backend fixture before routing traffic to the recovered writer.
const fs = require('node:fs');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {Client} = require('pg');
const {checkoutInTransaction,normalize} = require('./src/api/checkout');
async function main() {
  const {writer,acks,systemId} = JSON.parse(fs.readFileSync(0,'utf8'));
  assert(['db-restored','db-standby'].includes(writer));
  const db=new Client({host:writer,user:'postgres',password:process.env.POSTGRES_PASSWORD,database:'flashsale_db'});
  await db.connect();
  const result={replayed:[],quarantined:[]};
  try {
    const identity=await db.query('SELECT system_identifier::text AS id, pg_is_in_recovery() AS recovering FROM pg_control_system()');
    assert.equal(identity.rows[0].id,systemId);
    assert.equal(identity.rows[0].recovering,false);
    for(const ack of acks.sort((a,b)=>Number(a.orderId)-Number(b.orderId))) {
      await db.query('BEGIN');
      try{
        const s=ack.snapshot;
        assert(s.syntheticAddressId==='load-fixture-v1' && s.paymentSimulation==='SIMULATED_PAID');
        const payload=normalize(ack.key,{user_id:s.userId,items:ack.items,payment_method:s.paymentMethod});
        assert.equal(createHash('sha256').update(JSON.stringify(payload)).digest('hex'),s.requestHash);
        await db.query('LOCK TABLE orders IN SHARE ROW EXCLUSIVE MODE');
        const {order}=await checkoutInTransaction(db,ack.key,payload,undefined,ack.orderId);
        assert.equal(String(order.id),String(ack.orderId));
        assert.equal(order.total_amount,s.totalAmount);
        assert.equal(order.payment_simulation,s.paymentSimulation);
        assert.equal(order.delivery_address,'Synthetic test address');
        assert.equal(createHash('sha256').update(order.delivery_address).digest('hex'),s.addressSha256);
        const lines=order.items.map(({product_id,quantity,unit_price})=>({product_id,quantity,unit_price}));
        assert.deepEqual(lines,s.items);
        await db.query("SELECT setval(pg_get_serial_sequence('orders','id'),GREATEST((SELECT max(id) FROM orders),(SELECT last_value FROM orders_id_seq)),true)");
        await db.query('COMMIT');
        result.replayed.push(ack.key);
      }catch(error){
        await db.query('ROLLBACK');
        result.quarantined.push({key:ack.key,reason:error.code || error.name});
      }
    }
  }finally{await db.end()}
  console.log(JSON.stringify(result));
}
main().catch(()=>{console.error('Fixture reconciliation failed');process.exitCode=1});

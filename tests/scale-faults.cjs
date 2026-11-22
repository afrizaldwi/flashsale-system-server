'use strict';
// Executed inside one disposable backend with the web workers disabled.
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const {pool,closePools} = require('/app/src/config/db');
const {createQueue} = require('/app/src/api/scale-queue');
const body = {user_id:1000,payment_method:'QRIS',items:[{product_id:1,quantity:1},{product_id:2,quantity:1}]};
const key = randomUUID();
Object.assign(process.env,{SCALE_BACKLOG:'1',SCALE_WAITING:'1',SCALE_RETRIES:'2'});
const queue = createQueue(pool);
async function main() {
  const [,ticket] = await queue.submit(key,body);
  assert.equal(ticket.state,'PENDING');
  assert(!ticket.order);
  assert.deepEqual((await queue.submit(key,body))[1],ticket);
  await assert.rejects(queue.submit(key,{...body,user_id:1001}),/IDEMPOTENCY_CONFLICT/);
  await assert.rejects(queue.status(key,'f'.repeat(64)),/INVALID_TICKET/);
  const [,waiting] = await queue.submit(randomUUID(),body);
  assert.equal(waiting.state,'WAITING');
  assert.equal((await queue.submit(randomUUID(),body))[0],429);
  // Sever the worker connection at the database, with its transaction still open.
  const interrupted = after => createQueue({connect:async () => {
    const client = await pool.connect();
    return {release:() => client.release(true), query:async (sql,args) => {
      const result = await client.query(sql,args);
      if (after(sql)) {
        await pool.query('SELECT pg_terminate_backend($1)',[client.processID]);
        throw Error('lost worker connection');
      }
      return result;
    }};
  }});
  await assert.rejects(interrupted(sql=>sql.startsWith('UPDATE scale_command SET state=$2')).processOne());
  assert.equal((await queue.status(key,ticket.token))[1].state,'PENDING');
  assert.equal((await pool.query('SELECT count(*) FROM orders')).rows[0].count,'0');
  await assert.rejects(interrupted(sql=>sql==='COMMIT').processOne());
  assert.equal((await queue.status(key,ticket.token))[1].state,'CONFIRMED');
  assert.equal((await queue.submit(key,body))[1].order.items.length,2);
  assert.equal((await pool.query('SELECT count(*) FROM orders')).rows[0].count,'1');
  await pool.query("UPDATE scale_command SET expires=now()-interval '1 second' WHERE key=$1",[waiting.key]);
  await queue.promote();
  assert.equal((await queue.status(waiting.key,waiting.token))[0],410);
  const [,overdue] = await queue.submit(randomUUID(),body);
  await pool.query("UPDATE scale_command SET available=now()-interval '3 minutes' WHERE key=$1",[overdue.key]);
  await queue.processOne();
  assert.equal((await queue.status(overdue.key,overdue.token))[1].state,'DEAD');
  // Inject a retriable database error independent of business validation.
  await pool.query("CREATE FUNCTION fixture_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'fixture fault'; END $$; CREATE TRIGGER fixture_fail BEFORE INSERT ON orders FOR EACH ROW EXECUTE FUNCTION fixture_fail()");
  const [,failed] = await queue.submit(randomUUID(),body);
  await queue.processOne();
  assert.equal((await queue.status(failed.key,failed.token))[1].state,'PENDING');
  await pool.query('UPDATE scale_command SET available=now() WHERE key=$1',[failed.key]);
  await queue.processOne();
  assert.equal((await queue.status(failed.key,failed.token))[1].state,'DEAD');
  await pool.query('DROP TRIGGER fixture_fail ON orders');
  await pool.query("UPDATE scale_command SET state='PENDING',available=now() WHERE key=$1 AND state='DEAD'",[failed.key]);
  await queue.processOne();
  assert.equal((await queue.status(failed.key,failed.token))[1].state,'CONFIRMED');
  const [,pending] = await queue.submit(randomUUID(),body);
  console.log(JSON.stringify({crashBeforeCommit:'redelivered',crashAfterCommit:'confirmed once',expired:true,
    retry:true,deadLetter:true,manualRedrive:true,pending}));
}
async function legacy() {
  const {checkout}=require('/app/src/api/checkout');
  const original=await checkout(pool,key,body);
  await assert.rejects(queue.submit(key,{...body,user_id:1001}),/IDEMPOTENCY_CONFLICT/);
  const [status,replay]=await queue.submit(key,body);
  assert.equal(status,200);
  assert.deepEqual(replay.order,original.order);
  assert.equal((await pool.query('SELECT count(*) FROM scale_command WHERE key=$1',[key])).rows[0].count,'0');
  console.log('legacy replay and conflict passed');
}
(process.argv[2]==='--legacy' ? legacy() : main()).catch(error => {console.error(error);process.exitCode=1;}).finally(closePools);


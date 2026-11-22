'use strict';
const { createHash, createHmac, timingSafeEqual } = require('node:crypto');
const { cpus } = require('node:os');
const { normalize, CheckoutError, checkoutInTransaction, orderSelect, uuid } = require('./checkout');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function limit(name, fallback, max = 100000) {
  const value = Number(process.env[name] || fallback);
  if (!Number.isInteger(value) || value < 1 || value > max) throw Error('Invalid ' + name);
  return value;
}
async function transaction(pool, operation, mark) {
  const client = await pool.connect();
  mark?.('pool');
  let discard = false;
  try {
    await client.query('BEGIN');
    mark?.('begin');
    const result = await operation(client);
    await client.query('COMMIT');
    mark?.('commit');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { discard = true; }
    throw error;
  } finally { client.release(discard); }
}
function createQueue(pool) {
  const secret = process.env.SCALE_TOKEN_SECRET;
  if (!secret || secret.length < 32) throw Error('Provide a shared fixture token secret');
  const sign = key => createHmac('sha256', secret).update(key).digest('hex');
  const backlog = limit('SCALE_BACKLOG', 64);
  const room = limit('SCALE_WAITING', 256);
  const rate = limit('SCALE_RATE', 250);
  const slots = limit('SCALE_GLOBAL_WORKERS', 4, 64);
  const concurrency = limit('SCALE_LOCAL_WORKERS', 2, 4);
  const maxAge = limit('SCALE_TARGET_SECONDS', 5);
  const retryLimit = limit('SCALE_RETRIES', 3);
  const recoverySeconds = limit('SCALE_RECOVERY_SECONDS',120);
  let stopped = false;
  let inflight = 0;
  let admissionRejected = 0;
  let pressured = false;
  let previousCpu;
  let workerSequence = 0;
  async function samplePressure() {
    const totals = cpus().reduce((v,cpu) => {
      v.idle += cpu.times.idle;
      v.total += Object.values(cpu.times).reduce((a,b) => a+b,0);
      return v;
    },{idle:0,total:0});
    const busy = previousCpu && totals.total > previousCpu.total &&
      1-(totals.idle-previousCpu.idle)/(totals.total-previousCpu.total)>0.90;
    previousCpu=totals;
    const locks = await pool.query("SELECT count(*) AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'");
    pressured = busy || Number(locks.rows[0].n)>=slots || pool.waitingCount>0;
  }
  function reply(row) {
    if (row.state === 'CONFIRMED') return [200, {state:row.state, order:row.result}];
    if (row.state === 'REJECTED') return [row.result.status, {state:row.state,code:row.result.code}];
    if (row.state === 'DEAD') return [503,{state:'DEAD',code:'RECOVERY_REQUIRED'}];
    if (row.state === 'EXPIRED') return [410,{state:'EXPIRED',code:'TICKET_EXPIRED'}];
    return [row.state === 'PENDING' ? 202 : 200, {state:row.state, key:row.key, token:sign(row.key)}];
  }
  async function submit(rawKey, input) {
    const body = normalize(rawKey, input);
    const key = rawKey.toLowerCase();
    const json = JSON.stringify(body);
    return transaction(pool, async client => {
      // Serialize only admissions. Worker transactions never acquire this lock.
      await client.query('SELECT pg_advisory_xact_lock(10013,1)');
      const prior = (await client.query(`SELECT c.*,c.body=$2::jsonb AS matches,o.request_hash AS receipt_hash
        FROM (SELECT $1::uuid AS id) k LEFT JOIN scale_command c ON c.key=k.id
        LEFT JOIN orders o ON o.idempotency_key=k.id`,[key,json])).rows[0];
      if (prior.receipt_hash && prior.state !== 'CONFIRMED') {
        if (prior.receipt_hash!==createHash('sha256').update(json).digest('hex')) throw new CheckoutError(409,'IDEMPOTENCY_CONFLICT');
        const receipt=await client.query(orderSelect+' WHERE o.idempotency_key=$1',[key]);
        return [200,{state:'CONFIRMED',order:receipt.rows[0]}];
      }
      if (prior.state) {
        if (!prior.matches) throw new CheckoutError(409,'IDEMPOTENCY_CONFLICT');
        return reply(prior);
      }
      await client.query("UPDATE scale_command SET state='EXPIRED' WHERE state='WAITING' AND expires <= now()");
      const {rows:[counts]} = await client.query(`
        SELECT (SELECT count(*) FROM scale_command WHERE state='WAITING') AS waiting,
          (SELECT count(*) FROM scale_command WHERE state='PENDING') AS depth,
          (SELECT count(*) FROM scale_command WHERE enqueued > clock_timestamp()-interval '1 second') AS recent,
          (SELECT extract(epoch FROM clock_timestamp()-min(enqueued)) FROM scale_command WHERE state='PENDING') AS age`);
      const admit = +counts.waiting === 0 && counts.depth < backlog && counts.recent < rate && counts.age < maxAge;
      if (!admit && counts.waiting >= room) return [429,{state:'FULL',code:'ROOM_FULL'}];
      const {rows:[row]} = await client.query(`
        INSERT INTO scale_command(key,body,state,enqueued) VALUES ($1,$2,$3,CASE WHEN $3='PENDING' THEN clock_timestamp() END) RETURNING *`,
        [key,json,admit ? 'PENDING' : 'WAITING']);
      return reply(row);
    });
  }
  async function status(key, token) {
    if (!uuid.test(key) || !/^[0-9a-f]{64}$/.test(token || '') ||
      !timingSafeEqual(Buffer.from(sign(key)), Buffer.from(token))) throw new CheckoutError(403,'INVALID_TICKET');
    const {rows:[row]} = await pool.query('SELECT * FROM scale_command WHERE key=$1',[key]);
    if (!row) throw new CheckoutError(404,'UNKNOWN_TICKET');
    return reply(row);
  }
  async function promote() {
    await transaction(pool, async client => {
      if (!(await client.query('SELECT pg_try_advisory_xact_lock(10013,1) AS ok')).rows[0].ok) return;
      await client.query("UPDATE scale_command SET state='EXPIRED' WHERE state='WAITING' AND expires<=clock_timestamp()");
      await client.query(`UPDATE scale_command SET state='PENDING',enqueued=clock_timestamp(),available=clock_timestamp() WHERE key IN
        (SELECT key FROM scale_command WHERE state='WAITING' AND expires>clock_timestamp()
        AND NOT EXISTS(SELECT 1 FROM scale_command WHERE state='PENDING' AND enqueued<clock_timestamp()-$3*interval '1 second')
        ORDER BY joined,key LIMIT (SELECT greatest(0,least($1-(SELECT count(*) FROM scale_command WHERE state='PENDING'),
        $2-(SELECT count(*) FROM scale_command WHERE enqueued>clock_timestamp()-interval '1 second')))))`,[backlog,rate,maxAge]);
    });
  }
  async function processOne() {
    const profile = process.env.CHECKOUT_PROFILE==='yes' && ++workerSequence % 32===0;
    const start = performance.now();
    let previous = start;
    const phases = {};
    const mark = profile ? phase => {
      const now = performance.now();
      phases[phase] = now-previous;
      previous = now;
    } : undefined;
    let outcome;
    const processed = await transaction(pool, async client => {
      const slot = await client.query('SELECT id FROM scale_worker_slot WHERE id<=$1 ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED',[slots]);
      if (!slot.rowCount) return false;
      const {rows:[cmd]} = await client.query(`SELECT *, available < clock_timestamp()-$1*interval '1 second' AS overdue
        FROM scale_command WHERE state='PENDING' AND available<=now()
        ORDER BY available,enqueued LIMIT 1 FOR UPDATE SKIP LOCKED`,[recoverySeconds]);
      if (!cmd) return false;
      if (cmd.overdue) {
        // A killed session cannot persist its retry counter. Bound automatic recovery by age too.
        await client.query(`UPDATE scale_command SET state='DEAD',finished=clock_timestamp(),
          result='{"code":"RECOVERY_TIMEOUT","status":503}' WHERE key=$1`,[cmd.key]);
        outcome='DEAD';
        return true;
      }
      mark?.('claim');
      const started = (await client.query('SELECT clock_timestamp() AS ts')).rows[0].ts;
      await client.query('SAVEPOINT cart');
      let state, result;
      try {
        // JSONB changes property order. Normalize again for the historical receipt fingerprint.
        result = (await checkoutInTransaction(client,cmd.key,normalize(cmd.key,cmd.body),mark)).order;
        state = 'CONFIRMED';
      } catch (error) {
        await client.query('ROLLBACK TO SAVEPOINT cart');
        const business = error instanceof CheckoutError;
        state = business ? 'REJECTED' : cmd.attempts + 1 >= retryLimit ? 'DEAD' : 'PENDING';
        result = {code:business ? error.message : error.code || 'PROCESSING_FAILURE',status:business ? error.status : 503};
      }
      await client.query(`UPDATE scale_command SET state=$2,result=$3,attempts=attempts+1,started=$4,
        finished=CASE WHEN $2<>'PENDING' THEN clock_timestamp() END,available=clock_timestamp()+interval '500 milliseconds' WHERE key=$1`,
        [cmd.key,state,JSON.stringify(result),started]);
      outcome = state;
      return true;
    },mark);
    if (processed && profile) console.log(JSON.stringify({event:'checkout_profile',samples:[{outcome,phases,totalMs:performance.now()-start}]}));
    return processed;
  }
  async function loop(task, idle) {
    while (!stopped) {
      try {
        if (pool.waitingCount || !(await task())) await delay(idle);
      } catch (error) {
        console.error(JSON.stringify({event:'queue_worker_error',code:error.code || error.name}));
        await delay(500);
      }
    }
  }
  async function boundedSubmit(key,body) {
    if (inflight >= 3) {
      admissionRejected++;
      return [429,{state:'FULL',code:'ADMISSION_BUSY'}];
    }
    inflight++;
    try {
      const response = await submit(key,body);
      if (response[0]===429) admissionRejected++;
      return response;
    } finally {inflight--;}
  }
  async function metrics() {
    const {rows:[row]}=await pool.query(`SELECT
      count(*) FILTER(WHERE state='WAITING')::int AS waiting,
      count(enqueued)::int AS admitted,
      count(*) FILTER(WHERE state='PENDING')::int AS depth,
      coalesce(extract(epoch FROM clock_timestamp()-min(enqueued) FILTER(WHERE state='PENDING')),0)::float8 AS oldest_seconds,
      count(*) FILTER(WHERE state='EXPIRED')::int AS expired,
      count(*) FILTER(WHERE state='REJECTED')::int AS business_rejected,
      count(*) FILTER(WHERE state='CONFIRMED')::int AS completed,
      count(*) FILTER(WHERE state='DEAD')::int AS dead_letters,
      coalesce(sum(greatest(0,attempts-1)),0)::int AS retries FROM scale_command`);
    return {...row,local_admission_rejections:admissionRejected};
  }
  return {submit:boundedSubmit,status,metrics,processOne,promote,start() {
    loop(samplePressure,1000);
    loop(promote,200);
    for (let i=0;i<concurrency;i++) loop(() => i>0 && pressured ? false : processOne(),50);
  }, stop() {stopped=true;}};
}
module.exports = {createQueue};


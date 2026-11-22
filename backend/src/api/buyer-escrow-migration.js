'use strict';

const { createHash } = require('node:crypto');
const { CheckoutError } = require('./checkout');
const { inTransaction, withRegistryLock, lockWriter } = require('./buyer-escrow-transfers');
const { readEscrowShard } = require('./buyer-escrow-audit');

const conflict = () => new CheckoutError(409,'ESCROW_MOVE_CONFLICT');
const unavailable = () => new CheckoutError(503,'ESCROW_MOVE_FENCED');
const userBucket = '((u.id::bigint*37)%4096)::int';
const orderBucket = '((o.user_id::bigint*37)%4096)::int';
const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');

async function readBucket(client,bucket) {
  const {rows:[snapshot]} = await client.query(`
    SELECT jsonb_build_object(
      'users',coalesce((SELECT jsonb_agg(to_jsonb(u) ORDER BY u.id) FROM users u WHERE ${userBucket}=$1),'[]'),
      'orders',coalesce((SELECT jsonb_agg(to_jsonb(o) ||
        jsonb_build_object('id',o.id::text,'total_amount',o.total_amount::text) ORDER BY o.id)
        FROM orders o WHERE ${orderBucket}=$1),'[]'),
      'items',coalesce((SELECT jsonb_agg(to_jsonb(i) || jsonb_build_object('id',i.id::text,
        'order_id',i.order_id::text,'unit_price',i.unit_price::text) ORDER BY i.id)
        FROM order_items i JOIN orders o ON o.id=i.order_id WHERE ${orderBucket}=$1),'[]')
    ) AS data
  `,[bucket]);
  return snapshot.data;
}

async function getNode(control,shard) {
  const {rows:[node]}=await control.query('SELECT * FROM r4.nodes WHERE shard=$1 AND active',[shard]);
  if (!node) throw unavailable();
  return node;
}

async function registryTransaction(control,work) {
  await control.query('BEGIN');
  try {
    const result=await work();
    await control.query('COMMIT');
    return result;
  } catch (error) {
    await control.query('ROLLBACK');
    throw error;
  }
}

async function openMove(control,bucket,target) {
  return registryTransaction(control,async()=>{
    const {rows:[pending]}=await control.query("SELECT * FROM r4.moves WHERE bucket=$1 AND step<>'retired'",[bucket]);
    if (pending) {
      if (pending.target!==target) throw conflict();
      return pending;
    }
    const {rows:[route]}=await control.query('SELECT * FROM r4.routes WHERE bucket=$1 AND active FOR UPDATE',[bucket]);
    if (!route) throw unavailable();
    if (route.shard===target) {
      const {rows:[completed]}=await control.query("SELECT * FROM r4.moves WHERE bucket=$1 AND to_epoch=$2 AND step='retired'",
        [bucket,route.epoch]);
      if (completed) return completed;
      throw conflict();
    }
    await getNode(control,target);
    await control.query('UPDATE r4.routes SET active=false WHERE bucket=$1',[bucket]);
    const {rows:[begun]}=await control.query(`
      INSERT INTO r4.moves(bucket,source,target,from_epoch,to_epoch,step)
      VALUES ($1,$2,$3,$4,$4+1,'draining') RETURNING *
    `,[bucket,route.shard,target,route.epoch]);
    return begun;
  });
}

async function fenceSource(pool,node,identity,move) {
  return inTransaction(pool,async client=>{
    await lockWriter(client,node,identity);
    const changed=await client.query('UPDATE r4.buckets SET active=false WHERE bucket=$1 AND epoch=$2',
      [move.bucket,move.from_epoch]);
    if (changed.rowCount!==1) throw unavailable();
  });
}

async function copyToTarget(pool,node,identity,move,data) {
  return inTransaction(pool,async client=>{
    await lockWriter(client,node,identity);
    const staged=await client.query(`
      INSERT INTO r4.buckets(bucket,epoch,active) VALUES ($1,$2,false)
      ON CONFLICT (bucket) DO UPDATE SET epoch=excluded.epoch
      WHERE NOT r4.buckets.active AND r4.buckets.epoch<=excluded.epoch
    `,[move.bucket,move.to_epoch]);
    if (staged.rowCount!==1) throw unavailable();
    await client.query('INSERT INTO users SELECT * FROM jsonb_populate_recordset(NULL::users,$1) ON CONFLICT DO NOTHING',
      [JSON.stringify(data.users)]);
    await client.query(`
      INSERT INTO orders OVERRIDING SYSTEM VALUE
      SELECT * FROM jsonb_populate_recordset(NULL::orders,$1) ON CONFLICT DO NOTHING
    `,[JSON.stringify(data.orders)]);
    await client.query(`
      INSERT INTO order_items OVERRIDING SYSTEM VALUE
      SELECT * FROM jsonb_populate_recordset(NULL::order_items,$1) ON CONFLICT DO NOTHING
    `,[JSON.stringify(data.items)]);
    const verified=await readBucket(client,move.bucket);
    if (digest(verified)!==digest(data)) throw conflict();
    return digest(verified);
  });
}

async function publish(control,pool,node,identity,move) {
  await inTransaction(pool,async client=>{
    await lockWriter(client,node,identity);
    const active=await client.query('UPDATE r4.buckets SET active=true WHERE bucket=$1 AND epoch=$2',
      [move.bucket,move.to_epoch]);
    if (active.rowCount!==1) throw unavailable();
  });
  return registryTransaction(control,async()=>{
    const routed=await control.query(`
      UPDATE r4.routes SET shard=$2,epoch=$3,active=true
      WHERE bucket=$1 AND NOT active AND shard=$4 AND epoch=$5
    `,[move.bucket,move.target,move.to_epoch,move.source,move.from_epoch]);
    if (routed.rowCount!==1) throw unavailable();
    await control.query("UPDATE r4.moves SET step='published' WHERE bucket=$1 AND to_epoch=$2",[move.bucket,move.to_epoch]);
  });
}

async function retireSource(pool,node,identity,move) {
  await inTransaction(pool,async client=>{
    await lockWriter(client,node,identity);
    const {rows:[marker]}=await client.query('SELECT digest FROM r4.retired_buckets WHERE bucket=$1 AND epoch=$2',
      [move.bucket,move.from_epoch]);
    if (marker) {
      if (marker.digest!==move.digest) throw conflict();
      return;
    }
    const fence=await client.query('SELECT 1 FROM r4.buckets WHERE bucket=$1 AND epoch=$2 AND NOT active FOR SHARE',
      [move.bucket,move.from_epoch]);
    if (fence.rowCount!==1 || digest(await readBucket(client,move.bucket))!==move.digest) throw unavailable();
    await client.query(`DELETE FROM order_items i USING orders o WHERE i.order_id=o.id AND ${orderBucket}=$1`,[move.bucket]);
    await client.query(`DELETE FROM orders o WHERE ${orderBucket}=$1`,[move.bucket]);
    await client.query('INSERT INTO r4.retired_buckets VALUES ($1,$2,$3)',[move.bucket,move.from_epoch,move.digest]);
  });
}

async function moveBucket(registry,writers,identity,{bucket,target},afterFence) {
  if (!Number.isInteger(bucket) || bucket<0 || bucket>4095 || !['a','b','c'].includes(target)) {
    throw new CheckoutError(400,'INVALID_ESCROW_MOVE');
  }
  return withRegistryLock(registry,identity,async control=>{
    const move=await openMove(control,bucket,target);
    if (move.step==='retired') return {...move,replayed:true};
    const [sourceNode,targetNode]=await Promise.all([getNode(control,move.source),getNode(control,target)]);
    const source=writers[move.source];
    const destination=writers[target];
    const step=async(next,sha=move.digest)=>{
      await control.query('UPDATE r4.moves SET step=$3,digest=$4 WHERE bucket=$1 AND to_epoch=$2',
        [move.bucket,move.to_epoch,next,sha]);
      Object.assign(move,{step:next,digest:sha});
    };
    if (move.step==='draining') {
      await fenceSource(source,sourceNode,identity,move);
      await step('fenced');
      if (afterFence) await afterFence(move);
    }
    if (move.step==='fenced') {
      const data=await readBucket(source,bucket);
      const sha=await copyToTarget(destination,targetNode,identity,move,data);
      await step('copied',sha);
    }
    if (move.step==='copied') {
      await publish(control,destination,targetNode,identity,move);
      move.step='published';
    }
    await retireSource(source,sourceNode,identity,move);
    await step('retired');
    return move;
  });
}

async function retireShard(registry,writers,identity,shard) {
  if (!['a','b','c'].includes(shard)) throw new CheckoutError(400,'INVALID_ESCROW_SHARD');
  return withRegistryLock(registry,identity,async control=>{
    const existing=await control.query('SELECT incarnation FROM r4.retired_nodes WHERE shard=$1',[shard]);
    if (existing.rowCount) return {shard,retired:true,replayed:true,incarnation:existing.rows[0].incarnation};
    const node=await getNode(control,shard);
    const {rows:[state]}=await control.query(`
      SELECT (SELECT count(*)::int FROM r4.nodes WHERE active) AS writers,
             (SELECT count(*)::int FROM r4.routes WHERE shard=$1) AS routes,
             (SELECT count(*)::int FROM r4.transfers WHERE (donor=$1 OR recipient=$1) AND NOT complete) AS transfers,
             (SELECT count(*)::int FROM r4.moves WHERE (source=$1 OR target=$1) AND step<>'retired') AS moves
    `,[shard]);
    if (state.writers<=2 || state.routes || state.transfers || state.moves) throw conflict();
    const snapshot=await inTransaction(writers[shard],async client=>{
      const changed=await client.query(`
        UPDATE r4.identity i SET writable=false
        WHERE i.fixture=$1 AND i.project=$2 AND i.shard=$3 AND i.incarnation=$4 AND i.system_id=$5
          AND NOT pg_is_in_recovery() AND i.system_id=(SELECT system_identifier::text FROM pg_control_system())
      `,[identity.fixture,identity.project,shard,node.incarnation,node.system_id]);
      if (changed.rowCount!==1) throw unavailable();
      const read=await readEscrowShard(client);
      if (read.orders || read.items || read.buckets?.length || read.stock.some(p=>p.available || p.sold)) throw conflict();
      return read;
    });
    await registryTransaction(control,async()=>{
      await control.query('INSERT INTO r4.retired_nodes(shard,system_id,incarnation,snapshot) VALUES ($1,$2,$3,$4)',
        [shard,node.system_id,node.incarnation,JSON.stringify(snapshot)]);
      const changed=await control.query('UPDATE r4.nodes SET active=false WHERE shard=$1 AND incarnation=$2',
        [shard,node.incarnation]);
      if (changed.rowCount!==1) throw unavailable();
    });
    return {shard,retired:true,replayed:false,incarnation:node.incarnation,archiveDigest:digest(snapshot)};
  });
}

module.exports = { moveBucket, retireShard };

'use strict';

const { createHash } = require('node:crypto');
const { CheckoutError, positiveInt } = require('./checkout');
const { inTransaction, withRegistryLock } = require('./buyer-escrow-transfers');

const refused = () => new CheckoutError(503,'ESCROW_RECOVERY_CUT_UNVERIFIED');

async function inventoryDigest(client) {
  const {rows:[state]}=await client.query(`
    SELECT jsonb_build_object(
      'products',(SELECT jsonb_agg(p ORDER BY p.id) FROM products p),
      'orders',coalesce((SELECT jsonb_agg(o ORDER BY o.id) FROM orders o),'[]'),
      'items',coalesce((SELECT jsonb_agg(i ORDER BY i.id) FROM order_items i),'[]'),
      'buckets',coalesce((SELECT jsonb_agg(b ORDER BY b.bucket) FROM r4.buckets b),'[]'),
      'transfers',coalesce((SELECT jsonb_agg(t ORDER BY t.id,t.direction) FROM r4.transfers t),'[]')
    )::text AS snapshot,
    (SELECT count(*)::int FROM orders) AS receipts,
    (SELECT count(*)::int FROM r4.transfers WHERE direction='out' AND NOT complete) AS pending_effects
  `);
  return { digest:createHash('sha256').update(state.snapshot).digest('hex'),
    receipts:state.receipts, pending_effects:state.pending_effects };
}

async function writerState(client,identity,node) {
  const {rows:[state]}=await client.query(`
    SELECT incarnation,writable FROM r4.identity i
    WHERE i.fixture=$1 AND i.project=$2 AND i.shard=$3 AND i.system_id=$4
      AND i.system_id=(SELECT system_identifier::text FROM pg_control_system())
      AND NOT pg_is_in_recovery()
    FOR UPDATE OF i
  `,[identity.fixture,identity.project,node.shard,node.system_id]);
  if (!state) throw refused();
  return state;
}

async function registeredNode(control,shard) {
  const {rows:[node]}=await control.query(`
    SELECT n.* FROM r4.nodes n LEFT JOIN r4.retired_nodes r USING(shard)
    WHERE n.shard=$1 AND r.shard IS NULL
  `,[shard]);
  if (!node) throw refused();
  return node;
}

async function fenceBackupCut(registry,writers,identity,shard) {
  if (!['a','b','c'].includes(shard)) throw new CheckoutError(400,'INVALID_ESCROW_SHARD');
  return withRegistryLock(registry,identity,async control=>{
    const node=await registeredNode(control,shard);
    await control.query('UPDATE r4.nodes SET active=false WHERE shard=$1 AND incarnation=$2',[shard,node.incarnation]);
    const snapshot=await inTransaction(writers[shard],async client=>{
      const found=await writerState(client,identity,node);
      if (found.incarnation!==node.incarnation) throw refused();
      await client.query('UPDATE r4.identity SET writable=false');
      return inventoryDigest(client);
    });
    const inserted=await control.query(`
      INSERT INTO r4.recovery_cuts(shard,epoch,system_id,digest,receipts,pending_effects)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING digest
    `,[shard,node.incarnation,node.system_id,snapshot.digest,snapshot.receipts,snapshot.pending_effects]);
    if (!inserted.rowCount) {
      const existing=await control.query('SELECT digest FROM r4.recovery_cuts WHERE shard=$1 AND epoch=$2',[shard,node.incarnation]);
      if (existing.rows[0]?.digest!==snapshot.digest) throw refused();
    }
    return {...snapshot,shard,epoch:node.incarnation,systemId:node.system_id};
  });
}

async function activateRestoredCut(registry,writers,identity,{shard,epoch,digest}) {
  if (!['a','b','c'].includes(shard) || !positiveInt(epoch) || !/^[a-f0-9]{64}$/.test(digest || '')) {
    throw new CheckoutError(400,'INVALID_ESCROW_RECOVERY_CUT');
  }
  return withRegistryLock(registry,identity,async control=>{
    const node=await registeredNode(control,shard);
    const {rows:[cut]}=await control.query(`
      SELECT * FROM r4.recovery_cuts WHERE shard=$1 AND epoch=$2 AND digest=$3
    `,[shard,epoch,digest]);
    if (!cut || cut.system_id!==node.system_id) throw refused();
    if (node.active && node.incarnation===epoch+1) {
      const verified=await control.query(`
        SELECT 1 FROM r4.recovery_links WHERE shard=$1 AND from_epoch=$2 AND to_epoch=$2+1 AND verified_cut=$3
      `,[shard,epoch,digest]);
      if (verified.rowCount!==1) throw refused();
      return {shard,incarnation:epoch+1,digest,replayed:true};
    }
    if (node.active || node.incarnation!==epoch) throw refused();
    await inTransaction(writers[shard],async client=>{
      const found=await writerState(client,identity,node);
      const frozen=found.incarnation===epoch && !found.writable;
      const readyForPublish=found.incarnation===epoch+1 && found.writable;
      if ((!frozen && !readyForPublish) || (await inventoryDigest(client)).digest!==cut.digest) throw refused();
      if (frozen) await client.query('UPDATE r4.identity SET incarnation=$1,writable=true',[epoch+1]);
    });
    await control.query('BEGIN');
    try {
      await control.query('INSERT INTO r4.recovery_links VALUES ($1,$2,$2+1,$3)',[shard,epoch,digest]);
      const published=await control.query(`
        UPDATE r4.nodes SET incarnation=$2+1,active=true WHERE shard=$1 AND incarnation=$2 AND NOT active
      `,[shard,epoch]);
      if (published.rowCount!==1) throw refused();
      await control.query('COMMIT');
    } catch (error) {
      await control.query('ROLLBACK');
      throw error;
    }
    return {shard,incarnation:epoch+1,digest,verifiedReceipts:cut.receipts,
      verifiedPendingEffects:cut.pending_effects,replayed:false};
  });
}

module.exports = { activateRestoredCut, fenceBackupCut };

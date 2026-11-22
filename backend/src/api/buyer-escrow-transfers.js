'use strict';

const { CheckoutError, positiveInt, uuid } = require('./checkout');

const columns = ['donor','recipient','donor_epoch','recipient_epoch','sku','units'];
const matches = (left, right) => left && columns.every(key => left[key] === right[key]);
const invalid = () => new CheckoutError(409, 'ESCROW_TRANSFER_CONFLICT');
const fenced = () => new CheckoutError(503, 'ESCROW_TRANSFER_FENCED');
const roles = new Set(['a','b','c']);

async function inTransaction(pool, work) {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch { discard = true; }
    throw error;
  } finally {
    client.release(discard);
  }
}

async function withRegistryLock(registry, identity, work) {
  const client = await registry.connect();
  let locked = false;
  let discard = false;
  try {
    const {rowCount} = await client.query(`
      SELECT 1 FROM r4.identity i
      WHERE i.shard='registry' AND i.fixture=$1 AND i.project=$2 AND i.writable
        AND NOT pg_is_in_recovery()
        AND i.system_id=(SELECT system_identifier::text FROM pg_control_system())
    `,[identity.fixture,identity.project]);
    if (rowCount!==1) throw fenced();
    await client.query("SELECT pg_advisory_lock(hashtextextended($1, 4))",[identity.fixture]);
    locked = true;
    return await work(client);
  } finally {
    if (locked) {
      try { await client.query("SELECT pg_advisory_unlock(hashtextextended($1, 4))",[identity.fixture]); }
      catch { discard = true; }
    }
    client.release(discard);
  }
}

function normalizeTransfer(input) {
  const transfer = { id:typeof input?.id==='string' ? input.id.toLowerCase() : null, donor:input?.donor, recipient:input?.recipient,
    donor_epoch:input?.donor_epoch, recipient_epoch:input?.recipient_epoch, sku:input?.sku, units:input?.units };
  if (!uuid.test(transfer.id || '') || !roles.has(transfer.donor) || !roles.has(transfer.recipient) ||
      transfer.donor===transfer.recipient ||
      ![transfer.donor_epoch,transfer.recipient_epoch,transfer.sku,transfer.units].every(positiveInt)) {
    throw new CheckoutError(400, 'INVALID_ESCROW_TRANSFER');
  }
  return transfer;
}

async function nodeFor(client, role, recordedEpoch, resumed) {
  const {rows:[node]} = await client.query('SELECT * FROM r4.nodes WHERE shard=$1 AND active',[role]);
  if (!node) throw fenced();
  if (node.incarnation===recordedEpoch) return node;
  if (!resumed) throw fenced();
  const {rowCount} = await client.query(`
    WITH RECURSIVE chain(epoch) AS (
      SELECT $2::int
      UNION ALL
      SELECT r.to_epoch FROM chain JOIN r4.recovery_links r ON r.from_epoch=chain.epoch
      WHERE r.shard=$1 AND r.to_epoch<=$3
    ) SELECT 1 FROM chain WHERE epoch=$3
  `,[role,recordedEpoch,node.incarnation]);
  if (rowCount!==1) throw fenced();
  return node;
}

async function lockWriter(client, node, identity) {
  const {rowCount} = await client.query(`
    SELECT i.incarnation FROM r4.identity i
    WHERE i.fixture=$1 AND i.project=$2 AND i.shard=$3 AND i.incarnation=$4
      AND i.writable AND NOT pg_is_in_recovery() AND i.system_id=$5
      AND i.system_id=(SELECT system_identifier::text FROM pg_control_system())
    FOR SHARE OF i
  `,[identity.fixture,identity.project,node.shard,node.incarnation,node.system_id]);
  if (rowCount!==1) throw fenced();
}

function values(transfer) {
  return [transfer.id,...columns.map(key=>transfer[key])];
}

async function localEffect(pool, node, identity, transfer, direction) {
  return inTransaction(pool,async client=>{
    await lockWriter(client,node,identity);
    const {rows:[previous]} = await client.query('SELECT * FROM r4.transfers WHERE direction=$1 AND id=$2',
      [direction,transfer.id]);
    if (previous) {
      if (!matches(previous,transfer)) throw invalid();
      return { replayed:true, row:previous };
    }
    const delta = direction==='out' ? -transfer.units : transfer.units;
    const changed = await client.query('UPDATE products SET stock=stock+$2, updated_at=now() WHERE id=$1 AND stock+$2>=0',
      [transfer.sku,delta]);
    if (changed.rowCount!==1) throw new CheckoutError(409,'ESCROW_RIGHTS_UNAVAILABLE');
    const {rows:[row]} = await client.query(`
      INSERT INTO r4.transfers(id,donor,recipient,donor_epoch,recipient_epoch,sku,units,direction)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *
    `,[...values(transfer),direction]);
    return { replayed:false, row };
  });
}

async function completeDebit(pool,node,identity,transfer) {
  await inTransaction(pool,async client=>{
    await lockWriter(client,node,identity);
    const {rows:[row]} = await client.query("UPDATE r4.transfers SET complete=true WHERE id=$1 AND direction='out' RETURNING *",
      [transfer.id]);
    if (!matches(row,transfer)) throw invalid();
  });
}

function simulateInterruption(point, checkpoint, interrupt) {
  if (point!==checkpoint) return;
  interrupt?.(checkpoint);
  throw new CheckoutError(503,'ESCROW_TEST_INTERRUPTED_'+checkpoint.toUpperCase());
}

async function transferRights(registry,writers,identity,input,interruptAt=null,interrupt) {
  const transfer = normalizeTransfer(input);
  if (![null,'debit','credit'].includes(interruptAt)) throw new CheckoutError(400,'INVALID_ESCROW_CHECKPOINT');
  return withRegistryLock(registry,identity,async control=>{
    const {rows:[existing]} = await control.query('SELECT * FROM r4.transfers WHERE id=$1',[transfer.id]);
    if (existing && !matches(existing,transfer)) throw invalid();
    if (existing?.complete) return { id:transfer.id, complete:true, replayed:true };
    const donor = await nodeFor(control,transfer.donor,transfer.donor_epoch,Boolean(existing));
    const recipient = await nodeFor(control,transfer.recipient,transfer.recipient_epoch,Boolean(existing));
    if (!existing) await control.query(`
      INSERT INTO r4.transfers(id,donor,recipient,donor_epoch,recipient_epoch,sku,units)
      VALUES ($1,$2,$3,$4,$5,$6,$7)
    `,values(transfer));
    const debit = await localEffect(writers[donor.shard],donor,identity,transfer,'out');
    simulateInterruption(interruptAt,'debit',interrupt);
    const credit = await localEffect(writers[recipient.shard],recipient,identity,transfer,'in');
    simulateInterruption(interruptAt,'credit',interrupt);
    const after = await writers[recipient.shard].query("SELECT * FROM r4.transfers WHERE id=$1 AND direction='in'",[transfer.id]);
    if (!matches(after.rows[0],transfer)) throw fenced();
    await completeDebit(writers[donor.shard],donor,identity,transfer);
    await control.query('UPDATE r4.transfers SET complete=true WHERE id=$1',[transfer.id]);
    return { id:transfer.id, complete:true, replayed:false, debitReplayed:debit.replayed, creditReplayed:credit.replayed };
  });
}

module.exports = { inTransaction, withRegistryLock, lockWriter, transferRights };

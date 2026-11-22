'use strict';

const readShard = `
  WITH lines AS (
    SELECT i.order_id, sum(i.quantity*i.unit_price) AS amount,
      string_agg('{"product_id":'||i.product_id||',"quantity":'||i.quantity||'}',',' ORDER BY i.product_id) AS canonical
    FROM order_items i GROUP BY i.order_id
  ), sold AS (
    SELECT product_id,sum(quantity)::int AS units FROM order_items GROUP BY product_id
  )
  SELECT json_build_object(
    'orders',(SELECT count(*) FROM orders),
    'items',(SELECT count(*) FROM order_items),
    'stock',(SELECT json_agg(json_build_object('sku',p.id,'available',p.stock,'sold',coalesce(s.units,0)))
      FROM products p LEFT JOIN sold s ON s.product_id=p.id),
    'receipts',(SELECT json_agg(json_build_object('key',o.idempotency_key,'id',o.id::text,'buyer',o.user_id,
      'bucket',((o.user_id::bigint*37)%4096)::int)) FROM orders o),
    'transfers',(SELECT json_agg(t) FROM r4.transfers t),
    'buckets',(SELECT json_agg(b) FROM r4.buckets b WHERE b.active),
    'invalid',(SELECT count(*) FROM orders o LEFT JOIN lines l ON l.order_id=o.id
      WHERE l.amount IS DISTINCT FROM o.total_amount OR o.status<>'CONFIRMED' OR
        o.payment_simulation IS DISTINCT FROM 'SIMULATED_PAID' OR
        o.request_hash IS DISTINCT FROM encode(sha256(convert_to(
          '{"user_id":'||o.user_id||',"payment_method":"'||o.payment_method||'","items":['||l.canonical||']}', 'UTF8'
        )), 'hex')),
    'overQuota',(SELECT count(*) FROM (
      SELECT o.user_id,p.id FROM orders o JOIN order_items i ON i.order_id=o.id JOIN products p ON p.id=i.product_id
      GROUP BY o.user_id,p.id,p.max_per_user HAVING sum(i.quantity)>p.max_per_user
    ) quota)
  ) AS audit`;

const signature = row => JSON.stringify([row.donor,row.recipient,row.donor_epoch,row.recipient_epoch,row.sku,row.units]);

async function readEscrowShard(client) {
  const { rows: [{ audit }] } = await client.query(readShard);
  return audit;
}

async function auditEscrow(registry, writers) {
  const results = await Promise.all([
    registry.query('SELECT n.shard,v.snapshot FROM r4.nodes n LEFT JOIN r4.retired_nodes v USING(shard)'),
    registry.query('SELECT sku,units FROM r4.supply ORDER BY sku'),
    registry.query('SELECT * FROM r4.transfers'),
    registry.query('SELECT bucket,shard,epoch,active FROM r4.routes'),
    registry.query('SELECT key,buyer_id FROM r4.key_bindings'),
  ]);
  const [nodes, supply, intents, routes, bindings] = results.map(result => result.rows);
  const receipts = new Set();
  const ids = new Set();
  const routeMap = new Map(routes.map(row => [row.bucket,row]));
  const keyBindings = new Map(bindings.map(row => [row.key,row.buyer_id]));
  const transfers = new Map(intents.map(row => [row.id,{ intent: row }]));
  const rights = new Map(supply.map(row => [row.sku,{ sku:row.sku, supply:row.units, spendable:0, inFlight:0, sold:0 }]));
  const report = { orders:0, items:0, negative_stock:0, stock_mismatches:0, duplicate_keys:0, invalid_orders:0,
    quota_violations:0, ownership_violations:0, transfer_violations:0, perShard:{} };
  const resultsByNode = await Promise.all(nodes.map(async ({shard,snapshot}) =>
    [shard,snapshot ?? await readEscrowShard(writers[shard])]));

  for (const [shard,audit] of resultsByNode) {
    report.perShard[shard] = { orders:audit.orders, items:audit.items, available:audit.stock };
    report.orders += audit.orders;
    report.items += audit.items;
    report.invalid_orders += audit.invalid;
    report.quota_violations += audit.overQuota;
    for (const row of audit.stock) {
      const balance = rights.get(row.sku);
      if (!balance) { report.stock_mismatches++; continue; }
      if (row.available < 0) report.negative_stock++;
      balance.spendable += row.available;
      balance.sold += row.sold;
    }
    for (const bucket of audit.buckets ?? []) {
      const route = routeMap.get(bucket.bucket);
      if (!route?.active || route.shard !== shard || route.epoch !== bucket.epoch) report.ownership_violations++;
    }
    for (const row of audit.receipts ?? []) {
      if (receipts.has(row.key) || ids.has(row.id)) report.duplicate_keys++;
      receipts.add(row.key);
      ids.add(row.id);
      const route = routeMap.get(row.bucket);
      if (!route?.active || route.shard !== shard || keyBindings.get(row.key) !== row.buyer) report.ownership_violations++;
    }
    for (const row of audit.transfers ?? []) {
      const entry = transfers.get(row.id);
      if (!entry || entry[row.direction] || signature(entry.intent) !== signature(row) ||
          (row.direction === 'out' ? row.donor : row.recipient) !== shard) {
        report.transfer_violations++;
      } else {
        entry[row.direction] = row;
      }
    }
  }
  const activeLocal = new Set(resultsByNode.flatMap(([name,audit]) => (audit.buckets ?? [])
    .map(bucket => [name,bucket.bucket,bucket.epoch].join(':'))));
  for (const route of routes) if (route.active &&
      !activeLocal.has([route.shard,route.bucket,route.epoch].join(':'))) report.ownership_violations++;
  for (const { intent, out, in: incoming } of transfers.values()) {
    if ((incoming && !out) || (out?.complete && !incoming) ||
        (intent.complete && (!out?.complete || !incoming))) report.transfer_violations++;
    if (out && !incoming) rights.get(out.sku).inFlight += out.units;
  }
  for (const row of rights.values()) {
    if (row.supply !== row.spendable + row.inFlight + row.sold) report.stock_mismatches++;
  }
  return { ...report, rights: [...rights.values()], transfers: transfers.size };
}

module.exports = { auditEscrow, readEscrowShard };

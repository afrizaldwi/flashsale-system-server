'use strict';

const { withSession, assertNode } = require('./shard-sessions');

const coordinatorAudit = `WITH line_totals AS (
  SELECT o.idempotency_key AS key, o.request_hash, o.user_id, o.total_amount, o.id,
    sum(i.quantity*i.unit_price) AS amount, array_agg(i.product_id ORDER BY i.product_id) AS ids,
    jsonb_agg(jsonb_build_object('product_id',i.product_id,'quantity',i.quantity,'unit_price',i.unit_price::text)
      ORDER BY i.product_id) AS lines
  FROM orders o JOIN order_items i ON i.order_id=o.id GROUP BY o.id
), owned_lines AS (
  SELECT p.role,o.idempotency_key AS key,o.request_hash,o.user_id,i.product_id,i.quantity,i.unit_price
  FROM orders o JOIN order_items i ON i.order_id=o.id JOIN fs_dist.product_owner p USING (product_id)
), expected_branches AS (
  SELECT role,key,request_hash,jsonb_agg(jsonb_build_object('product_id',product_id,'quantity',quantity,
    'unit_price',unit_price::text) ORDER BY product_id) AS lines FROM owned_lines GROUP BY role,key,request_hash
), expected_per_user AS (
  SELECT role,user_id,product_id,sum(quantity) quantity FROM owned_lines GROUP BY role,user_id,product_id
)
SELECT (SELECT count(*) FROM orders) AS orders,(SELECT count(*) FROM order_items) AS items,
  (SELECT count(*) FROM (SELECT idempotency_key FROM orders GROUP BY 1 HAVING count(*) > 1) duplicates) AS duplicate_keys,
  (SELECT count(*) FROM orders o LEFT JOIN line_totals l ON l.id=o.id
    LEFT JOIN fs_dist.claim c ON o.idempotency_key=c.key LEFT JOIN fs_dist.branch_marker m ON m.key=c.key
    WHERE l.amount IS DISTINCT FROM o.total_amount OR c.product_ids IS DISTINCT FROM l.ids
    OR o.request_hash IS DISTINCT FROM c.request_hash OR c.request_hash IS DISTINCT FROM m.request_hash
    OR l.lines IS DISTINCT FROM m.lines OR c.decision IS DISTINCT FROM 'COMMIT' OR c.finished_at IS NULL)
    + (SELECT count(*) FROM fs_dist.claim c LEFT JOIN orders o ON o.idempotency_key=c.key
    WHERE c.decision='COMMIT' AND c.finished_at IS NOT NULL AND o.id IS NULL)
    + (SELECT count(*) FROM fs_dist.branch_marker m LEFT JOIN orders o ON o.idempotency_key=m.key WHERE o.id IS NULL) AS invalid_orders,
  (SELECT count(*) FROM fs_dist.claim WHERE finished_at IS NULL) AS pending,
  (SELECT max(extract(epoch FROM clock_timestamp()-created_at)) FROM fs_dist.claim WHERE finished_at IS NULL) AS oldest_pending_seconds,
  (SELECT count(*) FROM fs_dist.sku_fence) AS sku_fences,
  (SELECT count(*) FROM pg_prepared_xacts WHERE database=current_database()) AS prepared,
  (SELECT jsonb_object_agg(product_id,qty) FROM (SELECT product_id,sum(quantity) qty FROM owned_lines GROUP BY 1) totals) AS consumed,
  (SELECT jsonb_object_agg(role,digest) FROM (SELECT role,md5(string_agg(jsonb_build_array(key,request_hash,lines)::text,
    E'\n' ORDER BY key)) AS digest FROM expected_branches GROUP BY role) grouped) AS markers,
  (SELECT jsonb_object_agg(role,digest) FROM (SELECT role,md5(string_agg(jsonb_build_array(user_id,product_id,quantity)::text,
    E'\n' ORDER BY user_id,product_id)) AS digest FROM expected_per_user GROUP BY role) grouped) AS quotas`;

const shardAudit = `SELECT
  (SELECT jsonb_agg(jsonb_build_object('id',id,'initial',initial_stock,'stock',stock) ORDER BY id) FROM products) AS products,
  (SELECT count(*) FROM pg_prepared_xacts WHERE database=current_database()) AS prepared,
  (SELECT max(extract(epoch FROM clock_timestamp()-prepared)) FROM pg_prepared_xacts WHERE database=current_database()) AS oldest_prepared_seconds,
  (SELECT md5(string_agg(jsonb_build_array(key,request_hash,lines)::text,E'\n' ORDER BY key)) FROM fs_dist.branch_marker) AS markers,
  (SELECT md5(string_agg(jsonb_build_array(user_id,product_id,quantity)::text,E'\n' ORDER BY user_id,product_id))
    FROM fs_dist.user_product_quota) AS quotas,
  (SELECT count(*) FROM fs_dist.user_product_quota q JOIN products p ON p.id=q.product_id
    WHERE q.quantity>p.max_per_user) AS quota_violations`;

async function auditShards(pools, fixture) {
  const sample = (role, sql) => withSession(pools[role], async session => {
    await assertNode(session, fixture, role);
    return (await session.query(sql)).rows[0];
  });
  const [coordinator, a, b] = await Promise.all([sample('coordinator', coordinatorAudit),
    sample('a', shardAudit), sample('b', shardAudit)]);
  const products = [...a.products, ...b.products];
  const deltaErrors = products.filter(product => product.initial - product.stock !== Number(coordinator.consumed?.[product.id] || 0)).length;
  const markerErrors = Number(a.markers !== (coordinator.markers?.a ?? null)) + Number(b.markers !== (coordinator.markers?.b ?? null));
  const quotaErrors = Number(a.quotas !== (coordinator.quotas?.a ?? null)) + Number(b.quotas !== (coordinator.quotas?.b ?? null)) +
    Number(a.quota_violations) + Number(b.quota_violations);
  return {
    orders: coordinator.orders, items: coordinator.items, duplicate_keys: coordinator.duplicate_keys,
    invalid_orders: String(Number(coordinator.invalid_orders) + markerErrors),
    stock_mismatches: String(deltaErrors + quotaErrors),
    negative_stock: String(products.filter(product => product.stock < 0).length),
    participant_mismatches: String(markerErrors), quota_mismatches: String(quotaErrors),
    pending: coordinator.pending, sku_fences: coordinator.sku_fences,
    prepared: { coordinator: coordinator.prepared, a: a.prepared, b: b.prepared },
    oldest_pending_seconds: coordinator.oldest_pending_seconds,
    oldest_prepared_seconds: { a: a.oldest_prepared_seconds, b: b.oldest_prepared_seconds },
    observation: 'independent node snapshots; use quiescent samples for consistency acceptance',
  };
}

module.exports = { auditShards };

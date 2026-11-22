'use strict';

const { pool, isTransientDbError } = require('../config/db');
const {
  ensureRedisConnected,
  rollbackRedisReservation,
  bumpMonitorSummaryVersion,
  normalizeIdempotencyKey,
  DEFAULT_SALE_TTL_SECONDS,
  idemKey,
  idemOwnerKey,
} = require('../config/redis');
const { ORDERS_QUEUE, createConsumerChannel } = require('../config/rabbitmq');
const { isValidUserId } = require('../config/auth');

const PREFETCH_COUNT = 10;
const MAX_NON_TRANSIENT_RETRIES = 10;
const AUTO_CONFIRM_ORDER = String(process.env.AUTO_CONFIRM_ORDER || 'false').toLowerCase() === 'true';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryCounterKey(idempotencyKey) {
  return `retry:order:${normalizeIdempotencyKey(idempotencyKey)}`;
}

async function updateRedisIdemStatus(idempotencyKey, status, userId = null) {
  try {
    const redis = await ensureRedisConnected();
    const normKey = normalizeIdempotencyKey(idempotencyKey);
    await redis.set(idemKey(normKey), status, { EX: DEFAULT_SALE_TTL_SECONDS });
    if (userId) {
      await redis.set(idemOwnerKey(normKey), String(userId).trim(), { EX: DEFAULT_SALE_TTL_SECONDS });
    }
  } catch (err) {
    console.warn(`[OrderWorker] Redis idem status update failed for ${idempotencyKey}:`, err.message);
  }
}

async function incrementRetryAttempt(idempotencyKey) {
  try {
    const redis = await ensureRedisConnected();
    const key = retryCounterKey(idempotencyKey);
    const count = await redis.incr(key);
    await redis.expire(key, 3600);
    return count;
  } catch {
    return 1;
  }
}

async function clearRetryAttempt(idempotencyKey) {
  try {
    const redis = await ensureRedisConnected();
    await redis.del(retryCounterKey(idempotencyKey));
  } catch {
    // Non-fatal cleanup
  }
}

async function compensateDeadLetterReservation({ productId, userId, idempotencyKey, quantity }) {
  try {
    await rollbackRedisReservation({
      productId,
      userId,
      idempotencyKey,
      quantity,
      keepFailedStatus: true,
      idemTtlSeconds: DEFAULT_SALE_TTL_SECONDS,
    });
  } catch (compErr) {
    console.error(`[OrderWorker] Redis compensation failed for ${idempotencyKey}:`, compErr.message);
  }
}

async function processOrderMessage(channel, msg) {
  let payload;
  try {
    payload = JSON.parse(msg.content.toString('utf8'));
  } catch (parseErr) {
    console.error('[OrderWorker] Malformed JSON payload, sending to DLQ:', parseErr.message);
    channel.nack(msg, false, false);
    return;
  }

  const rawIdem = payload?.idempotencyKey;
  const userId = typeof payload?.userId === 'string' ? payload.userId.trim() : '';
  const productId = Number(payload?.productId);
  const quantity = Number(payload?.quantity);
  const idempotencyKey = normalizeIdempotencyKey(rawIdem);

  if (!idempotencyKey || !productId || !quantity || quantity <= 0) {
    console.error('[OrderWorker] Incomplete payload, sending to DLQ:', payload);
    channel.nack(msg, false, false);
    return;
  }

  if (!isValidUserId(payload?.userId)) {
    console.error(`[OrderWorker] Invalid userId control chars for ${idempotencyKey}, compensating Redis and routing to DLQ`);
    await compensateDeadLetterReservation({ productId, userId, idempotencyKey, quantity });
    await clearRetryAttempt(idempotencyKey);
    channel.nack(msg, false, false);
    return;
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');

    const existingRes = await client.query(
      'SELECT id, status, user_id FROM orders WHERE idempotency_key = $1',
      [idempotencyKey]
    );

    if (existingRes.rows.length > 0) {
      const existingRow = existingRes.rows[0];
      await client.query('ROLLBACK');
      if (!msg.fields?.redelivered) {
        await rollbackRedisReservation({
          productId,
          userId,
          idempotencyKey,
          quantity,
          keepFailedStatus: false,
          idemTtlSeconds: DEFAULT_SALE_TTL_SECONDS,
        }).catch(() => {});
      }
      await updateRedisIdemStatus(idempotencyKey, existingRow.status, existingRow.user_id);
      await clearRetryAttempt(idempotencyKey);
      channel.ack(msg);
      return;
    }

    const productRes = await client.query(
      'SELECT id, price, stock FROM products WHERE id = $1 FOR UPDATE',
      [productId]
    );

    if (productRes.rows.length === 0) {
      await client.query('ROLLBACK');
      console.error(`[OrderWorker] Product ${productId} not found, compensating Redis and routing ${idempotencyKey} to DLQ`);
      await compensateDeadLetterReservation({ productId, userId, idempotencyKey, quantity });
      await clearRetryAttempt(idempotencyKey);
      channel.nack(msg, false, false);
      return;
    }

    const product = productRes.rows[0];
    if (Number(product.stock) < Number(quantity)) {
      await client.query('ROLLBACK');
      console.warn(
        `[OrderWorker] Stock anomaly: product ${productId} stock=${product.stock} < qty=${quantity} for ${idempotencyKey}`
      );
      await compensateDeadLetterReservation({ productId, userId, idempotencyKey, quantity });
      await clearRetryAttempt(idempotencyKey);
      channel.ack(msg);
      return;
    }

    await client.query(
      'UPDATE products SET stock = stock - $1, updated_at = NOW() WHERE id = $2',
      [quantity, productId]
    );

    const initialStatus = AUTO_CONFIRM_ORDER ? 'CONFIRMED' : 'PENDING_PAYMENT';
    const totalPrice = Number(product.price) * Number(quantity);

    await client.query(
      `INSERT INTO orders (idempotency_key, user_id, product_id, quantity, total_price, status, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW() + INTERVAL '10 minutes')`,
      [idempotencyKey, userId, productId, quantity, totalPrice, initialStatus]
    );

    await client.query('COMMIT');

    await updateRedisIdemStatus(idempotencyKey, initialStatus, userId);
    await clearRetryAttempt(idempotencyKey);
    await bumpMonitorSummaryVersion();
    channel.ack(msg);
  } catch (err) {
    if (client) {
      await client.query('ROLLBACK').catch(() => {});
    }

    // Unique violation means another worker or prior run already committed this order
    if (err.code === '23505') {
      if (!msg.fields?.redelivered) {
        await rollbackRedisReservation({
          productId,
          userId,
          idempotencyKey,
          quantity,
          keepFailedStatus: false,
          idemTtlSeconds: DEFAULT_SALE_TTL_SECONDS,
        }).catch(() => {});
      }
      await updateRedisIdemStatus(idempotencyKey, 'PENDING_PAYMENT', userId);
      await clearRetryAttempt(idempotencyKey);
      channel.ack(msg);
      return;
    }

    if (isTransientDbError(err)) {
      console.warn(
        `[OrderWorker] Transient DB error for ${idempotencyKey} (${err.code || err.message}). Backing off 1500ms & requeuing.`
      );
      await sleep(1500);
      channel.nack(msg, false, true);
      return;
    }

    const attempt = await incrementRetryAttempt(idempotencyKey);
    console.error(
      `[OrderWorker] Non-transient error (attempt ${attempt}/${MAX_NON_TRANSIENT_RETRIES}) for ${idempotencyKey}:`,
      err.message
    );

    if (attempt >= MAX_NON_TRANSIENT_RETRIES) {
      console.error(`[OrderWorker] Max retries reached for ${idempotencyKey}, compensating Redis and routing to DLQ.`);
      await compensateDeadLetterReservation({ productId, userId, idempotencyKey, quantity });
      await clearRetryAttempt(idempotencyKey);
      channel.nack(msg, false, false);
    } else {
      await sleep(1000);
      channel.nack(msg, false, true);
    }
  } finally {
    if (client) {
      client.release();
    }
  }
}

async function startConsumer() {
  while (true) {
    try {
      await ensureRedisConnected();
      const channel = await createConsumerChannel(PREFETCH_COUNT);
      console.log(
        `[OrderWorker] Listening on '${ORDERS_QUEUE}' with prefetch=${PREFETCH_COUNT}, AUTO_CONFIRM_ORDER=${AUTO_CONFIRM_ORDER}`
      );

      await new Promise((resolve) => {
        channel.on('close', () => {
          console.warn('[OrderWorker] Consumer channel closed, reconnecting...');
          resolve();
        });
        channel.on('error', (err) => {
          console.error('[OrderWorker] Consumer channel error:', err.message);
        });

        channel.consume(
          ORDERS_QUEUE,
          (msg) => {
            if (!msg) return;
            processOrderMessage(channel, msg).catch((unhandledErr) => {
              console.error('[OrderWorker] Unexpected handler failure:', unhandledErr);
              try {
                channel.nack(msg, false, true);
              } catch {
                // Channel already closed
              }
            });
          },
          { noAck: false }
        );
      });
    } catch (err) {
      console.error('[OrderWorker] Startup/connection error, retrying in 2s:', err.message);
    }
    await sleep(2000);
  }
}

startConsumer();

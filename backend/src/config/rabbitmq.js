'use strict';

const amqp = require('amqplib');

const RABBITMQ_URL = process.env.RABBITMQ_URL || 'amqp://guest:guest@rabbitmq:5672';
const ORDERS_QUEUE = 'flashsale.orders';
const ORDERS_DLQ = 'flashsale.orders.dlq';

let connection = null;
let confirmChannel = null;
let connectingPromise = null;
let channelPromise = null;

async function setupQueues(channel) {
  await channel.assertQueue(ORDERS_DLQ, {
    durable: true,
  });

  await channel.assertQueue(ORDERS_QUEUE, {
    durable: true,
    arguments: {
      'x-dead-letter-exchange': '',
      'x-dead-letter-routing-key': ORDERS_DLQ,
    },
  });
}

function resetBrokerState() {
  confirmChannel = null;
  connection = null;
  connectingPromise = null;
  channelPromise = null;
}

async function getRabbitConnection() {
  if (connection) {
    return connection;
  }
  if (!connectingPromise) {
    connectingPromise = amqp
      .connect(RABBITMQ_URL, { timeout: 2000 })
      .then((conn) => {
        connection = conn;
        conn.on('error', (err) => {
          console.error('[RabbitMQ] Connection error:', err.message);
          resetBrokerState();
        });
        conn.on('close', () => {
          console.warn('[RabbitMQ] Connection closed');
          resetBrokerState();
        });
        return conn;
      })
      .catch((err) => {
        resetBrokerState();
        throw err;
      });
  }
  return connectingPromise;
}

async function getPublisherChannel() {
  if (confirmChannel) {
    return confirmChannel;
  }
  if (!channelPromise) {
    channelPromise = getRabbitConnection()
      .then((conn) => conn.createConfirmChannel())
      .then(async (ch) => {
        // High-concurrency publishes attach temporary close/error listeners per in-flight message
        ch.setMaxListeners(0);
        ch.on('error', (err) => {
          console.error('[RabbitMQ] Publisher channel error:', err.message);
          if (confirmChannel === ch) confirmChannel = null;
          channelPromise = null;
        });
        ch.on('close', () => {
          if (confirmChannel === ch) confirmChannel = null;
          channelPromise = null;
        });
        await setupQueues(ch);
        confirmChannel = ch;
        channelPromise = null;
        return ch;
      })
      .catch((err) => {
        confirmChannel = null;
        channelPromise = null;
        throw err;
      });
  }
  return channelPromise;
}

// Await ConfirmChannel broker ack so 202 guarantees queue persistence.
async function publishOrder(orderPayload) {
  const ch = await getPublisherChannel();
  const body = Buffer.from(JSON.stringify(orderPayload));

  await new Promise((resolve, reject) => {
    let settled = false;
    let frameDispatched = false;
    let timer = null;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      ch.removeListener('close', onClose);
      ch.removeListener('error', onError);
    };

    const finishResolve = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const finishReject = (err, maybeDelivered = false) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err && maybeDelivered) {
        err.maybeDelivered = true;
      }
      reject(err);
    };

    const onClose = () => finishReject(new Error('RabbitMQ publisher channel closed before confirm'), false);
    const onError = (err) => finishReject(err || new Error('RabbitMQ publisher channel error'), false);

    ch.once('close', onClose);
    ch.once('error', onError);

    timer = setTimeout(() => {
      finishReject(new Error('RabbitMQ publisher confirm timeout'), frameDispatched && Boolean(confirmChannel));
    }, 5000);

    try {
      ch.sendToQueue(
        ORDERS_QUEUE,
        body,
        {
          persistent: true,
          contentType: 'application/json',
          messageId: orderPayload.idempotencyKey,
        },
        (err) => {
          if (err) {
            finishReject(err, false);
          } else {
            finishResolve();
          }
        }
      );
      frameDispatched = true;
    } catch (syncErr) {
      if (confirmChannel === ch) {
        confirmChannel = null;
      }
      finishReject(syncErr, false);
    }
  });
}

async function createConsumerChannel(prefetchCount = 10) {
  const conn = await getRabbitConnection();
  const ch = await conn.createChannel();
  await setupQueues(ch);
  await ch.prefetch(prefetchCount);
  return ch;
}

function isRabbitConnected() {
  return Boolean(connection && confirmChannel);
}

module.exports = {
  ORDERS_QUEUE,
  ORDERS_DLQ,
  setupQueues,
  getRabbitConnection,
  getPublisherChannel,
  publishOrder,
  createConsumerChannel,
  isRabbitConnected,
};

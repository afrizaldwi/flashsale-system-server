-- KEYS[1] = system:flashsale:reconciling
-- KEYS[2] = idem:{idempotencyKey}
-- KEYS[3] = user_bought:{productId}:{userId}
-- KEYS[4] = stock:product:{productId}
-- KEYS[5] = idem_owner:{idempotencyKey}
-- ARGV[1] = quantity
-- ARGV[2] = max_per_user
-- ARGV[3] = idempotency & quota TTL seconds (default 90000)
-- ARGV[4] = userId

local reconciling = redis.call('GET', KEYS[1])
if reconciling == '1' then
  return -3
end

if redis.call('EXISTS', KEYS[2]) == 1 then
  return -2
end

local qty = tonumber(ARGV[1])
local maxPerUser = tonumber(ARGV[2])
local idemTtl = tonumber(ARGV[3]) or 90000
local ownerId = ARGV[4] or ''

local currentBought = tonumber(redis.call('GET', KEYS[3]) or '0') or 0
if currentBought < 0 then
  currentBought = 0
end
if (currentBought + qty) > maxPerUser then
  return -4
end

local stockRaw = redis.call('GET', KEYS[4])
if not stockRaw then
  return -1
end

local currentStock = tonumber(stockRaw)
if not currentStock or currentStock < qty then
  return -1
end

local remaining = redis.call('DECRBY', KEYS[4], qty)
redis.call('SET', KEYS[3], currentBought + qty, 'EX', idemTtl)
redis.call('SET', KEYS[2], 'QUEUED', 'EX', idemTtl)
if KEYS[5] and ownerId ~= '' then
  redis.call('SET', KEYS[5], ownerId, 'EX', idemTtl)
end

return remaining

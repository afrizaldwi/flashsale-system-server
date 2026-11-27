CREATE SCHEMA IF NOT EXISTS shard_tx;

-- Ensure orders has globally unique receipt_id UUID alongside disjoint 10^12 sequence block
ALTER TABLE orders ADD COLUMN IF NOT EXISTS receipt_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX IF NOT EXISTS orders_receipt_id_uidx ON orders(receipt_id);

CREATE TABLE IF NOT EXISTS shard_tx.local_identity (
    id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    project text NOT NULL,
    shard text NOT NULL,
    shard_seq integer NOT NULL CHECK (shard_seq > 0),
    site text NOT NULL CHECK (site IN ('jakarta', 'surabaya')),
    system_id text NOT NULL,
    incarnation integer NOT NULL DEFAULT 1 CHECK (incarnation > 0),
    writable boolean NOT NULL DEFAULT true,
    durability_mode text NOT NULL DEFAULT 'PROTECTED'
        CHECK (durability_mode IN ('PROTECTED', 'FENCING', 'DEGRADED', 'REPROTECTING')),
    metadata_version integer NOT NULL DEFAULT 1 CHECK (metadata_version > 0),
    sync_standby_name text NOT NULL DEFAULT '',
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS shard_tx.buyer_buckets (
    bucket integer PRIMARY KEY CHECK (bucket BETWEEN 0 AND 4095),
    epoch integer NOT NULL CHECK (epoch > 0),
    active boolean NOT NULL
);

CREATE TABLE IF NOT EXISTS shard_tx.key_buckets (
    bucket integer PRIMARY KEY CHECK (bucket BETWEEN 0 AND 4095),
    epoch integer NOT NULL CHECK (epoch > 0),
    active boolean NOT NULL
);

CREATE TABLE IF NOT EXISTS shard_tx.key_bindings (
    idempotency_key uuid PRIMARY KEY,
    key_bucket integer NOT NULL CHECK (key_bucket BETWEEN 0 AND 4095),
    buyer_id integer NOT NULL,
    request_hash text NOT NULL CHECK (length(request_hash) = 64),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS key_bindings_bucket_idx ON shard_tx.key_bindings(key_bucket, buyer_id);

CREATE TABLE IF NOT EXISTS shard_tx.buyer_quota (
    user_id integer NOT NULL CHECK (user_id > 0),
    product_id integer NOT NULL REFERENCES products(id),
    quantity bigint NOT NULL CHECK (quantity >= 0),
    PRIMARY KEY (user_id, product_id)
);

CREATE TABLE IF NOT EXISTS shard_tx.durability_barrier (
    shard text PRIMARY KEY,
    seq bigint NOT NULL DEFAULT 0,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS shard_tx.transfers (
    direction text NOT NULL CHECK (direction IN ('out', 'in')),
    id uuid NOT NULL,
    donor text NOT NULL,
    recipient text NOT NULL,
    donor_epoch integer NOT NULL CHECK (donor_epoch > 0),
    recipient_epoch integer NOT NULL CHECK (recipient_epoch > 0),
    sku integer NOT NULL REFERENCES products(id),
    units integer NOT NULL CHECK (units > 0),
    complete boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (direction, id),
    CHECK (donor <> recipient)
);

CREATE TABLE IF NOT EXISTS shard_tx.retired_buckets (
    kind text NOT NULL CHECK (kind IN ('buyer', 'key')),
    bucket integer NOT NULL CHECK (bucket BETWEEN 0 AND 4095),
    epoch integer NOT NULL CHECK (epoch > 0),
    digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
    retired_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (kind, bucket, epoch)
);

CREATE SCHEMA IF NOT EXISTS shard_tx;

-- Ensure orders has globally unique receipt_id UUID alongside disjoint 10^12 sequence block
ALTER TABLE orders ADD COLUMN IF NOT EXISTS receipt_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX IF NOT EXISTS orders_receipt_id_uidx ON orders(receipt_id);

-- Dukungan batas waktu pembayaran (default 5 menit): status PENDING -> CONFIRMED atau EXPIRED
ALTER TABLE orders ADD COLUMN IF NOT EXISTS expires_at timestamptz;
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK (status IN ('PENDING', 'CONFIRMED', 'EXPIRED'));
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_payment_simulation_check;
ALTER TABLE orders ADD CONSTRAINT orders_payment_simulation_check
    CHECK (payment_simulation IN ('PENDING_PAYMENT', 'SIMULATED_PAID', 'PAYMENT_EXPIRED'));
CREATE INDEX IF NOT EXISTS orders_pending_expires_idx ON orders(expires_at) WHERE status = 'PENDING';

CREATE TABLE IF NOT EXISTS shard_tx.local_identity (
    id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
    project text NOT NULL,
    shard text NOT NULL,
    shard_seq integer NOT NULL CHECK (shard_seq > 0),
    site text NOT NULL CHECK (site IN ('site-j', 'site-s')),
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

-- ── Least Privilege Role untuk Backend Aplikasi ──────────────────────────────
-- Backend tidak boleh memakai superuser postgres; hanya hak minimal CRUD yang dibutuhkan.
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'teduh_app') THEN
        CREATE ROLE teduh_app WITH NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT LOGIN;
    END IF;
END
$$;

GRANT USAGE ON SCHEMA public, shard_tx TO teduh_app;
GRANT SELECT ON public.users TO teduh_app;
GRANT SELECT, UPDATE ON public.products TO teduh_app;
GRANT SELECT, INSERT, UPDATE ON public.orders TO teduh_app;
GRANT SELECT, INSERT ON public.order_items TO teduh_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO teduh_app;
GRANT SELECT ON shard_tx.local_identity, shard_tx.buyer_buckets, shard_tx.key_buckets, shard_tx.transfers, shard_tx.retired_buckets TO teduh_app;
GRANT SELECT, INSERT, UPDATE ON shard_tx.key_bindings, shard_tx.buyer_quota TO teduh_app;
GRANT pg_read_all_stats TO teduh_app;

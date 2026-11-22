BEGIN;
\i /sharding/identity.sql

CREATE TABLE fs_dist.product_owner (
    product_id integer PRIMARY KEY REFERENCES products(id),
    role text NOT NULL CHECK (role = CASE WHEN mod(product_id, 2) = 0 THEN 'a' ELSE 'b' END)
);
INSERT INTO fs_dist.product_owner
SELECT id, CASE WHEN mod(id, 2) = 0 THEN 'a' ELSE 'b' END FROM products;

CREATE TABLE fs_dist.claim (
    key uuid PRIMARY KEY,
    request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
    product_ids integer[] NOT NULL CHECK (cardinality(product_ids) BETWEEN 1 AND 8),
    participants text[] NOT NULL CHECK (participants IN (ARRAY['a','coordinator'], ARRAY['b','coordinator'], ARRAY['a','b','coordinator'])),
    decision text CHECK (decision IN ('COMMIT', 'ABORT')),
    status integer,
    code text,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    decided_at timestamptz,
    finished_at timestamptz,
    CONSTRAINT valid_decision CHECK (
        (decision IS NULL AND status IS NULL AND code IS NULL AND decided_at IS NULL AND finished_at IS NULL)
        OR (decision IS NOT NULL AND decided_at IS NOT NULL AND (
            (decision = 'COMMIT' AND status IS NULL AND code IS NULL)
            OR (decision = 'ABORT' AND status IS NOT NULL AND status IN (400,409) AND code IS NOT NULL)))
    )
);
CREATE INDEX unfinished_claims ON fs_dist.claim (created_at) WHERE finished_at IS NULL;

CREATE FUNCTION fs_dist.monotone_claim() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (NEW.key, NEW.request_hash, NEW.product_ids, NEW.participants, NEW.created_at)
       IS DISTINCT FROM (OLD.key, OLD.request_hash, OLD.product_ids, OLD.participants, OLD.created_at)
       OR (OLD.decision IS NOT NULL AND (NEW.decision, NEW.status, NEW.code, NEW.decided_at)
           IS DISTINCT FROM (OLD.decision, OLD.status, OLD.code, OLD.decided_at))
       OR (OLD.finished_at IS NOT NULL AND NEW.finished_at IS DISTINCT FROM OLD.finished_at) THEN
        RAISE EXCEPTION 'Checkout decision or identity is immutable';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER monotone_claim BEFORE UPDATE ON fs_dist.claim FOR EACH ROW EXECUTE FUNCTION fs_dist.monotone_claim();

CREATE TABLE fs_dist.sku_fence (
    product_id integer PRIMARY KEY REFERENCES fs_dist.product_owner(product_id),
    key uuid NOT NULL REFERENCES fs_dist.claim(key)
);
CREATE INDEX sku_fence_checkout ON fs_dist.sku_fence (key);
ALTER TABLE orders ADD CONSTRAINT order_has_global_claim FOREIGN KEY (idempotency_key) REFERENCES fs_dist.claim(key);

CREATE FUNCTION fs_dist.protect_shadow_stock() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'Inventory belongs to the product owners in this fixture';
END;
$$;
CREATE TRIGGER protect_shadow_stock BEFORE UPDATE OF stock ON products
    FOR EACH ROW EXECUTE FUNCTION fs_dist.protect_shadow_stock();
COMMIT;

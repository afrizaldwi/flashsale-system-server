\getenv parity SHARD_PARITY
BEGIN;
\i /sharding/identity.sql

DELETE FROM products WHERE mod(id, 2) <> :parity;
ALTER TABLE products ADD CONSTRAINT inventory_write_owner CHECK (mod(id, 2) = :parity);

CREATE TABLE fs_dist.user_product_quota (
    user_id integer NOT NULL CHECK (user_id > 0),
    product_id integer NOT NULL REFERENCES products(id),
    quantity bigint NOT NULL CHECK (quantity > 0),
    PRIMARY KEY (user_id, product_id)
);
COMMIT;

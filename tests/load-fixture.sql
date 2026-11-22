BEGIN;
INSERT INTO users
SELECT id, 'Synthetic load buyer ' || id, 'Synthetic test address'
FROM generate_series(1000, 1999) id
ON CONFLICT DO NOTHING;
UPDATE products
SET initial_stock = initial_stock + (500000 - stock), stock = 500000,
    max_per_user = 500000, sale_start_at = now() - interval '1 hour', sale_end_at = now() + interval '1 day';
COMMIT;

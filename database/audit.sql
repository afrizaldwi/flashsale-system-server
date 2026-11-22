WITH consumed AS (
    SELECT product_id, sum(quantity) AS units
    FROM order_items JOIN orders ON orders.id = order_items.order_id
    WHERE orders.status = 'CONFIRMED' GROUP BY product_id
), totals AS (
    SELECT order_id, sum(quantity * unit_price) AS expected
    FROM order_items GROUP BY order_id
)
SELECT
    (SELECT count(*) FROM orders) AS orders,
    (SELECT count(*) FROM order_items) AS items,
    (SELECT count(*) FROM products WHERE stock < 0) AS negative_stock,
    (SELECT count(*) FROM products LEFT JOIN consumed ON product_id = id
        WHERE initial_stock - stock <> coalesce(units, 0)) AS stock_mismatches,
    (SELECT count(*) FROM (SELECT idempotency_key FROM orders GROUP BY 1 HAVING count(*) > 1) AS duplicates) AS duplicate_keys,
    (SELECT count(*) FROM orders LEFT JOIN totals ON order_id = id
        WHERE expected IS DISTINCT FROM total_amount) AS invalid_orders;

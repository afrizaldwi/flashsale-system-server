CREATE TABLE IF NOT EXISTS users (
    id integer PRIMARY KEY,
    name text NOT NULL,
    default_address text NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id integer NOT NULL REFERENCES users(id),
    idempotency_key uuid NOT NULL UNIQUE,
    request_hash text NOT NULL CHECK (length(request_hash) = 64),
    delivery_address text NOT NULL,
    payment_method text NOT NULL CHECK (payment_method IN ('BANK_TRANSFER', 'E_WALLET', 'QRIS')),
    total_amount numeric(18,2) NOT NULL CHECK (total_amount >= 0),
    status text NOT NULL DEFAULT 'CONFIRMED' CHECK (status IN ('PENDING', 'CONFIRMED', 'EXPIRED')),
    expires_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS order_items (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id bigint NOT NULL REFERENCES orders(id),
    product_id integer NOT NULL REFERENCES products(id),
    quantity integer NOT NULL CHECK (quantity > 0),
    unit_price numeric(12,2) NOT NULL CHECK (unit_price >= 0),
    UNIQUE (order_id, product_id)
);

CREATE INDEX IF NOT EXISTS orders_user_history ON orders(user_id, id DESC);
CREATE INDEX IF NOT EXISTS order_items_product ON order_items(product_id, order_id);

INSERT INTO users VALUES
    (1, 'Alya Demo', 'Jl. Taman Demo 1, Bandung 40111'),
    (2, 'Bima Demo', 'Jl. Kebun Demo 2, Site J 10110'),
    (3, 'Citra Demo', 'Jl. Daun Demo 3, Site S 60111')
ON CONFLICT (id) DO NOTHING;

-- Existing receipts predate explicit payment simulation and retain NULL.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_simulation text
    CHECK (payment_simulation IN ('PENDING_PAYMENT', 'SIMULATED_PAID', 'PAYMENT_EXPIRED'));

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS products (
    id SERIAL PRIMARY KEY,
    sku VARCHAR(50) NOT NULL UNIQUE,
    name VARCHAR(150) NOT NULL,
    description TEXT,
    price NUMERIC(12, 2) NOT NULL CHECK (price >= 0),
    image_path VARCHAR(255) NOT NULL,
    initial_stock INT NOT NULL CHECK (initial_stock >= 0),
    stock INT NOT NULL CHECK (stock >= 0),
    max_per_user INT NOT NULL DEFAULT 1 CHECK (max_per_user > 0),
    sale_start_at TIMESTAMPTZ NOT NULL,
    sale_end_at TIMESTAMPTZ NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Seed 3 stress-test SKUs (id 1-3) plus 5 TEDUH catalog items.
INSERT INTO products (sku, name, description, price, image_path, initial_stock, stock, max_per_user, sale_start_at, sale_end_at)
VALUES
  ('FS-PHONE-01', 'Flagship Phone X 5G & Earphone Monitor', 'Kurasi elektronik edisi Flash Sale dengan kuota terbatas.', 2999000, '/assets/product-images/phone-x-v1.webp', 200, 200, 1, NOW() - INTERVAL '10 minutes', NOW() + INTERVAL '24 hours'),
  ('FS-LAPTOP-02', 'Gaming Laptop Pro 15 & Desk Riser Oak', 'Paket meja kerja ergonomis dan perangkat komputasi Flash Sale.', 8499000, '/assets/product-images/laptop-pro-v1.webp', 50, 50, 1, NOW() - INTERVAL '10 minutes', NOW() + INTERVAL '24 hours'),
  ('FS-HEADSET-03', 'Wireless ANC Studio Headset', 'Headphone studio nirkabel dengan bantalan empuk kedap suara.', 349000, '/assets/product-images/headset-v1.webp', 300, 300, 2, NOW() - INTERVAL '10 minutes', NOW() + INTERVAL '24 hours'),
  ('FS-PANCI-04', 'Set Panci & Wajan Keramik Sage 10 Pcs', 'Keramik anti-lengket bebas PFOA, kompatibel kompor gas dan induksi.', 749000, '/assets/product-images/panci-sage-v1.webp', 120, 120, 2, NOW() - INTERVAL '10 minutes', NOW() + INTERVAL '24 hours'),
  ('FS-TOPLES-05', 'Set 3 Toples Keramik Tutup Kayu Bambu', 'Toples kedap udara warna pastel untuk penyimpanan bumbu dan teh.', 189000, '/assets/product-images/toples-bambu-v1.webp', 90, 90, 2, NOW() - INTERVAL '10 minutes', NOW() + INTERVAL '24 hours'),
  ('FS-LAMPU-06', 'Lampu Taman Solar Edison 12 Bohlam', 'Panel surya tahan cuaca dengan cahaya hangat otomatis saat senja.', 269000, '/assets/product-images/lampu-taman-v1.webp', 40, 40, 2, NOW() - INTERVAL '10 minutes', NOW() + INTERVAL '24 hours'),
  ('FS-SELIMUT-07', 'Selimut Pluche Motif Daun Tropis Krim', 'Serat mikro lembut bernapas, nyaman untuk ruang keluarga.', 179000, '/assets/product-images/selimut-daun-v1.webp', 80, 80, 2, NOW() - INTERVAL '10 minutes', NOW() + INTERVAL '24 hours'),
  ('FS-BANTAL-08', 'Bantal Duduk Lantai Linen Sage Biru 60cm', 'Sarung katun linen tebal dengan isian padat tahan kempes.', 259000, '/assets/product-images/bantal-linen-v1.webp', 60, 60, 2, NOW() - INTERVAL '10 minutes', NOW() + INTERVAL '24 hours')
ON CONFLICT (sku) DO NOTHING;

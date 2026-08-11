-- Initial schema for coil/retail CRM
-- Run via: npm run migrate

CREATE EXTENSION IF NOT EXISTS "pgcrypto"; -- for gen_random_uuid()

CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  name TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  phone TEXT UNIQUE NOT NULL,
  email TEXT,
  address TEXT,
  tags TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_customers_tags ON customers USING GIN (tags);
CREATE INDEX IF NOT EXISTS idx_customers_name ON customers USING GIN (to_tsvector('english', name));

DO $$ BEGIN
  CREATE TYPE product_type_enum AS ENUM ('coil', 'retail', 'stonecoated');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS purchases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  product_type product_type_enum NOT NULL,
  quantity NUMERIC NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC NOT NULL CHECK (unit_price >= 0),
  total NUMERIC NOT NULL CHECK (total >= 0),
  purchase_date DATE NOT NULL DEFAULT CURRENT_DATE,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_purchases_customer ON purchases(customer_id);
CREATE INDEX IF NOT EXISTS idx_purchases_product_type ON purchases(product_type);

CREATE TABLE IF NOT EXISTS segments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT UNIQUE NOT NULL,
  rule_json JSONB NOT NULL,
  is_system BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS customer_segments (
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  segment_id UUID NOT NULL REFERENCES segments(id) ON DELETE CASCADE,
  assigned_by TEXT NOT NULL DEFAULT 'auto', -- 'auto' | 'manual'
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (customer_id, segment_id)
);

DO $$ BEGIN
  CREATE TYPE comm_type_enum AS ENUM ('whatsapp', 'call', 'sms', 'visit', 'other');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE comm_direction_enum AS ENUM ('outbound', 'inbound');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS communication_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  type comm_type_enum NOT NULL,
  direction comm_direction_enum NOT NULL DEFAULT 'outbound',
  timestamp TIMESTAMPTZ NOT NULL DEFAULT now(),
  notes TEXT
);
CREATE INDEX IF NOT EXISTS idx_comm_customer ON communication_log(customer_id);

-- Seed default segmentation rules. rule_json is interpreted by segmentEngine.js.
-- Supported rule shapes:
--   { "type": "count_gt", "product_type": "coil", "value": 10 }
--   { "type": "any_purchase", "product_type": "stonecoated" }
--   { "type": "only_product_type", "product_type": "retail" }
INSERT INTO segments (name, rule_json, is_system) VALUES
  ('wholesale', '{"type":"count_gt","product_type":"coil","value":10}', true),
  ('stonecoated', '{"type":"any_purchase","product_type":"stonecoated"}', true),
  ('retail', '{"type":"only_product_type","product_type":"retail"}', true)
ON CONFLICT (name) DO NOTHING;

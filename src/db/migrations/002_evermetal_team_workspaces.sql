ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'marketer';
ALTER TABLE users ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';

ALTER TABLE customers ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS company TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS location TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS customer_class TEXT NOT NULL DEFAULT 'retail';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS buyer_type TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS segment TEXT NOT NULL DEFAULT 'new contact';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS products TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS preferred_gauge TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS preferred_colour TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS reorder_days INTEGER NOT NULL DEFAULT 30;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS payment_behaviour TEXT NOT NULL DEFAULT 'not assessed';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS project_stage TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS next_follow_up DATE;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS relationship_status TEXT NOT NULL DEFAULT 'new';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS relationship_score INTEGER NOT NULL DEFAULT 20;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS relationship_notes TEXT;

ALTER TABLE customers DROP CONSTRAINT IF EXISTS customers_phone_key;
CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_owner_phone ON customers(owner_id, phone);
CREATE INDEX IF NOT EXISTS idx_customers_owner ON customers(owner_id);
CREATE INDEX IF NOT EXISTS idx_customers_follow_up ON customers(owner_id, next_follow_up);

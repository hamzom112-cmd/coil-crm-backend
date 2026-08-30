-- Offline-sync support.
-- The mobile app now keeps a local SQLite copy of customers/purchases/
-- communications as the source of truth for day-to-day use, and syncs with
-- this database in the background. That requires two things this schema
-- didn't have yet:
--   1. updated_at on every syncable table, so /api/sync/pull can return
--      "everything changed since <timestamp>" instead of the whole table.
--   2. Soft deletes (deleted_at) instead of hard DELETEs, so a deletion
--      made on one device can be seen and applied by another device during
--      a pull sync. A hard-deleted row leaves no trace to sync.

ALTER TABLE purchases ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE purchases ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE communication_log ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE communication_log ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE segments ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE segments ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_customers_updated_at ON customers(updated_at);
CREATE INDEX IF NOT EXISTS idx_purchases_updated_at ON purchases(updated_at);
CREATE INDEX IF NOT EXISTS idx_comm_updated_at ON communication_log(updated_at);

-- Keep updated_at current automatically on every UPDATE, so app code never
-- has to remember to set it by hand.
CREATE OR REPLACE FUNCTION set_updated_at() RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_customers_updated_at ON customers;
CREATE TRIGGER trg_customers_updated_at BEFORE UPDATE ON customers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_purchases_updated_at ON purchases;
CREATE TRIGGER trg_purchases_updated_at BEFORE UPDATE ON purchases
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_comm_updated_at ON communication_log;
CREATE TRIGGER trg_comm_updated_at BEFORE UPDATE ON communication_log
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Adds three business features requested for this upgrade:
--   1. lead_source — where a customer came from (referral/walk-in/WhatsApp/
--      site visit/other), so the business can see which channel actually
--      brings in customers.
--   2. balance_due — running credit balance per customer, for businesses
--      that sell on credit terms. Reduced via "Record Payment" in the app;
--      increased manually or (in a future pass) automatically from unpaid
--      purchases.
--   3. products — a shared price list, the same list every staff member's
--      phone sees, used by the new Quote screen so quotes are consistent
--      no matter who's writing them.

ALTER TABLE customers ADD COLUMN IF NOT EXISTS lead_source TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS balance_due NUMERIC NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  product_type product_type_enum NOT NULL,
  unit_price NUMERIC NOT NULL CHECK (unit_price >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_products_updated_at ON products(updated_at);

DROP TRIGGER IF EXISTS trg_products_updated_at ON products;
CREATE TRIGGER trg_products_updated_at BEFORE UPDATE ON products
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

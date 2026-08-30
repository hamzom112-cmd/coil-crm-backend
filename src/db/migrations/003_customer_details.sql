-- Adds richer customer detail fields, driven by the new Import Review
-- screen on mobile (which lets staff fill these in before a contact is
-- ever saved, whether it came from the phone's address book or a CSV).
--
-- business_type: free-text label for what kind of buyer this is
--   (e.g. "Roofing contractor", "Hardware store", "Individual homeowner")
--   — separate from segment tags (wholesale/retail/stonecoated), which
--   describe BUYING BEHAVIOUR and are computed automatically. business_type
--   is a manual, descriptive field the business fills in themselves.
-- notes: free-text field for anything staff want to remember about this
--   customer (how they were referred, site address details, preferences).

ALTER TABLE customers ADD COLUMN IF NOT EXISTS business_type TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS notes TEXT;

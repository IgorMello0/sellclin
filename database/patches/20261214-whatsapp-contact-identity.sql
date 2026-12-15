BEGIN;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS contact_identity JSONB;
CREATE TABLE IF NOT EXISTS whatsapp_contacts (
  id SERIAL PRIMARY KEY, company_id INTEGER NOT NULL, phone_number_id TEXT NOT NULL, waba_id TEXT NOT NULL,
  contact_key TEXT NOT NULL, phone TEXT, user_id TEXT, name TEXT, changed_at TIMESTAMP(3) NOT NULL, source TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS wa_contacts_identity ON whatsapp_contacts(company_id,phone_number_id,waba_id,contact_key);
CREATE INDEX IF NOT EXISTS wa_contacts_phone ON whatsapp_contacts(company_id,phone_number_id,phone);
CREATE INDEX IF NOT EXISTS wa_contacts_user ON whatsapp_contacts(company_id,phone_number_id,user_id);
CREATE TABLE IF NOT EXISTS whatsapp_contact_sync (
  company_id INTEGER NOT NULL, phone_number_id TEXT NOT NULL, waba_id TEXT NOT NULL, status TEXT NOT NULL,
  request_id TEXT, updated_at TIMESTAMP(3) NOT NULL, PRIMARY KEY (company_id, phone_number_id, waba_id)
);
COMMIT;

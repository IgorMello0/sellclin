BEGIN;
CREATE TABLE IF NOT EXISTS platform_client_profiles (
  company_id INTEGER PRIMARY KEY REFERENCES empresas(id) ON DELETE RESTRICT,
  contact_name TEXT, contact_email TEXT, contact_phone TEXT,
  price_cents INTEGER CHECK (price_cents IS NULL OR price_cents >= 0),
  implementation TEXT NOT NULL DEFAULT 'not_started', notes TEXT,
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS platform_payments (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE RESTRICT,
  actor_id INTEGER NOT NULL REFERENCES professionals(id) ON DELETE RESTRICT,
  request_id TEXT NOT NULL UNIQUE,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  paid_at TIMESTAMP(3) NOT NULL, method TEXT NOT NULL, reference TEXT, notes TEXT,
  plan_code TEXT NOT NULL, billing_cycle TEXT NOT NULL,
  previous_access_ends_at TIMESTAMP(3), access_ends_at TIMESTAMP(3) NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS platform_payments_company_id_created_at_idx ON platform_payments(company_id, created_at);
CREATE TABLE IF NOT EXISTS platform_contract_events (
  id SERIAL PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE RESTRICT,
  actor_id INTEGER NOT NULL REFERENCES professionals(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL, data JSONB NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS platform_contract_events_company_id_created_at_idx ON platform_contract_events(company_id, created_at);
COMMIT;

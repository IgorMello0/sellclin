BEGIN;
ALTER TABLE bot_configuracoes
  ADD COLUMN IF NOT EXISTS external_knowledge BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS event_webhook_url TEXT,
  ADD COLUMN IF NOT EXISTS event_webhook_secret TEXT,
  ADD COLUMN IF NOT EXISTS event_include_phone BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS clinic_booking_rules (
  company_id INTEGER PRIMARY KEY REFERENCES empresas(id) ON DELETE CASCADE ON UPDATE CASCADE,
  rules JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS bot_integration_events (
  event_id TEXT PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES empresas(id) ON DELETE CASCADE ON UPDATE CASCADE,
  agent_id INTEGER NOT NULL REFERENCES agentes_ia(id) ON DELETE CASCADE ON UPDATE CASCADE,
  destination_hash TEXT NOT NULL,
  payload JSONB NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  delivered_at TIMESTAMP(3),
  failed_at TIMESTAMP(3)
);
CREATE INDEX IF NOT EXISTS bot_integration_events_due_idx ON bot_integration_events(next_attempt_at);
COMMIT;

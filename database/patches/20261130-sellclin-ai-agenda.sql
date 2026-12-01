BEGIN;
ALTER TABLE bot_configuracoes ADD COLUMN IF NOT EXISTS agenda_access JSONB,
  ADD COLUMN IF NOT EXISTS appointment_follow_up JSONB;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS bot_agent_id INTEGER,
  ADD COLUMN IF NOT EXISTS bot_conversation_id INTEGER;
ALTER TABLE conversas ADD COLUMN IF NOT EXISTS appointment_follow_up_allowed BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE bot_integration_events ADD COLUMN IF NOT EXISTS sending_at TIMESTAMP(3);
ALTER TABLE bot_integration_events ADD COLUMN IF NOT EXISTS delivery_outcome TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS integration_key TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS tasks_integration_key_key ON tasks(integration_key);
COMMIT;

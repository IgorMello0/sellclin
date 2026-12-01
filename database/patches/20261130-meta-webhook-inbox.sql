BEGIN;
ALTER TABLE whatsapp_webhook_events
  ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS lease_until TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS lease_token TEXT;

CREATE INDEX IF NOT EXISTS whatsapp_webhook_events_due_idx
  ON whatsapp_webhook_events(provider, status, next_attempt_at);

DO $$
BEGIN
  IF to_regprocedure('sellclin_bot_message_received()') IS NOT NULL AND to_regclass('mensagens') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS sellclin_bot_message_received ON mensagens;
    CREATE TRIGGER sellclin_bot_message_received AFTER INSERT ON mensagens FOR EACH ROW
      WHEN (NEW.sender::text <> 'cliente' OR current_setting('sellclin.meta_inbox_ingest', true) IS DISTINCT FROM 'on')
      EXECUTE FUNCTION sellclin_bot_message_received();
  END IF;
END $$;
COMMIT;

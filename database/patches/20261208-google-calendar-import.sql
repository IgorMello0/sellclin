BEGIN;

ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS google_import_source TEXT,
  ADD COLUMN IF NOT EXISTS google_imported_title TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS appointments_google_import_key
  ON appointments (company_id, google_import_source, google_event_id);

COMMIT;

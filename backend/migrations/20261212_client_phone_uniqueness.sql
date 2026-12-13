-- MANUAL PRODUCTION MIGRATION.
-- Do not execute until a verified Railway volume backup or pg_dump exists.
-- Review duplicate phone rows per client before running.
BEGIN;
ALTER TABLE wa_contacts DROP CONSTRAINT IF EXISTS wa_contacts_phone_key;
CREATE UNIQUE INDEX IF NOT EXISTS wa_contacts_client_phone_uq ON wa_contacts(client_id, phone) WHERE client_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS wa_contacts_admin_phone_uq ON wa_contacts(phone) WHERE client_id IS NULL;
COMMIT;

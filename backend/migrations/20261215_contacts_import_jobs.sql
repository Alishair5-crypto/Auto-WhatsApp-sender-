-- Persistent asynchronous CSV / Excel contact imports.
-- Safe additive migration: does not delete or rewrite existing contacts or campaigns.
ALTER TABLE wa_contacts ADD COLUMN IF NOT EXISTS email text;

CREATE TABLE IF NOT EXISTS wa_contact_import_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id bigint NOT NULL REFERENCES wa_clients(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'processing', 'completed', 'failed')),
  payload jsonb NOT NULL DEFAULT '[]'::jsonb,
  total integer NOT NULL CHECK (total BETWEEN 1 AND 10000),
  imported integer NOT NULL DEFAULT 0,
  duplicates integer NOT NULL DEFAULT 0,
  failed integer NOT NULL DEFAULT 0,
  failed_rows jsonb NOT NULL DEFAULT '[]'::jsonb,
  claimed_at timestamptz,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS wa_contact_import_jobs_worker_idx
  ON wa_contact_import_jobs(status, claimed_at, created_at);

CREATE INDEX IF NOT EXISTS wa_contacts_client_phone_idx
  ON wa_contacts(client_id, phone);

CREATE INDEX IF NOT EXISTS wa_contacts_client_email_idx
  ON wa_contacts(client_id, email);

BEGIN;
ALTER TABLE wa_campaigns ADD COLUMN IF NOT EXISTS status_reason text;
DO $$
DECLARE constraint_row record;
BEGIN
  FOR constraint_row IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'wa_campaigns'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE wa_campaigns DROP CONSTRAINT %I', constraint_row.conname);
  END LOOP;
END $$;
ALTER TABLE wa_campaigns
  ADD CONSTRAINT wa_campaigns_status_check
  CHECK (status IN ('scheduled','queued','sending','paused','completed','failed'));
COMMIT;

-- Pool campaign foundation and per-client cumulative cap.
-- Additive and repeat-safe: does not alter or delete legacy campaign rows.
CREATE TABLE IF NOT EXISTS wa_client_campaign_limits (
  client_id BIGINT PRIMARY KEY REFERENCES wa_clients(id) ON DELETE CASCADE,
  total_cap INTEGER NOT NULL DEFAULT 500 CHECK (total_cap BETWEEN 1 AND 1000000),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO wa_client_campaign_limits (client_id, total_cap)
SELECT id, 500 FROM wa_clients
ON CONFLICT (client_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS wa_campaign_pools (
  id BIGSERIAL PRIMARY KEY,
  client_id BIGINT NOT NULL REFERENCES wa_clients(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  total_target INTEGER NOT NULL CHECK (total_target BETWEEN 1 AND 1000000),
  daily_target INTEGER NOT NULL CHECK (daily_target BETWEEN 1 AND 1000000),
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','paused','completed','failed')),
  cursor_position BIGINT NOT NULL DEFAULT 0 CHECK (cursor_position >= 0),
  next_run_at TIMESTAMPTZ NOT NULL,
  timezone TEXT NOT NULL DEFAULT 'Asia/Karachi',
  window_start TIME NOT NULL DEFAULT TIME '09:00',
  window_end TIME NOT NULL DEFAULT TIME '18:00',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (daily_target <= total_target),
  UNIQUE (id, client_id)
);
CREATE INDEX IF NOT EXISTS wa_campaign_pools_client_created_idx
  ON wa_campaign_pools (client_id, created_at DESC);
CREATE INDEX IF NOT EXISTS wa_campaign_pools_client_status_next_idx
  ON wa_campaign_pools (client_id, status, next_run_at);

CREATE UNIQUE INDEX IF NOT EXISTS wa_contacts_id_client_uq ON wa_contacts(id, client_id);

CREATE TABLE IF NOT EXISTS wa_campaign_pool_items (
  id BIGSERIAL PRIMARY KEY,
  pool_id BIGINT NOT NULL,
  client_id BIGINT NOT NULL REFERENCES wa_clients(id) ON DELETE CASCADE,
  contact_id BIGINT,
  sequence_no BIGINT NOT NULL CHECK (sequence_no > 0),
  phone TEXT NOT NULL,
  normalized_phone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','processing','sent','delivered','failed_retryable','failed_final','skipped')),
  attempt_count SMALLINT NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 3),
  next_attempt_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (pool_id, sequence_no),
  UNIQUE (pool_id, normalized_phone),
  UNIQUE (pool_id, id, client_id),
  FOREIGN KEY (pool_id, client_id) REFERENCES wa_campaign_pools(id, client_id) ON DELETE CASCADE,
  FOREIGN KEY (contact_id, client_id) REFERENCES wa_contacts(id, client_id) ON DELETE SET NULL (contact_id)
);
CREATE INDEX IF NOT EXISTS wa_campaign_pool_items_pending_idx
  ON wa_campaign_pool_items (pool_id, status, sequence_no);
CREATE INDEX IF NOT EXISTS wa_campaign_pool_items_client_phone_idx
  ON wa_campaign_pool_items (client_id, normalized_phone);

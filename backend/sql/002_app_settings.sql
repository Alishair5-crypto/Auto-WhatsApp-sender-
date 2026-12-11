create table if not exists public.app_settings (
  config_key text primary key,
  config_value jsonb not null,
  updated_at timestamptz not null default now()
);

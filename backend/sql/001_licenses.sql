create table if not exists public.licenses (
  license_hash text primary key,
  client_name text not null,
  numbers text[] not null default '{}',
  expiry date not null,
  device_id text,
  sent_today integer not null default 0 check (sent_today >= 0),
  last_sent_date date,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.wa_sender_events (
  id bigint generated always as identity primary key,
  license_hash text not null references public.licenses(license_hash) on delete cascade,
  event_type text not null check (event_type in ('sent','failed','blocked','login','device_unlock','renewal')),
  destination text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists licenses_active_expiry_idx on public.licenses(active,expiry);
create index if not exists wa_sender_events_license_created_idx on public.wa_sender_events(license_hash,created_at desc);

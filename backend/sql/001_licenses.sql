-- Apply this migration to a dedicated Supabase project for Auto WhatsApp Sender.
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
alter table public.licenses enable row level security;
alter table public.wa_sender_events enable row level security;
revoke all on public.licenses, public.wa_sender_events from anon, authenticated;
create index if not exists licenses_active_expiry_idx on public.licenses(active,expiry);
create index if not exists wa_sender_events_license_created_idx on public.wa_sender_events(license_hash,created_at desc);
create or replace function public.record_wa_sender_success(p_license_hash text,p_today date,p_daily_limit integer,p_destination text)
returns jsonb language plpgsql security invoker set search_path=public as $$
declare v public.licenses%rowtype;
begin
  update public.licenses set sent_today=case when last_sent_date=p_today then sent_today+1 else 1 end,
    last_sent_date=p_today,updated_at=now()
  where license_hash=p_license_hash and active=true and expiry>=p_today
    and (last_sent_date is distinct from p_today or sent_today<p_daily_limit)
  returning * into v;
  if not found then
    return jsonb_build_object('ok',false,'status',429,'error','License expired, inactive, or daily limit reached');
  end if;
  insert into public.wa_sender_events(license_hash,event_type,destination)
  values(p_license_hash,'sent',p_destination);
  return jsonb_build_object('ok',true,'sent_today',v.sent_today);
end $$;
revoke all on function public.record_wa_sender_success(text,date,integer,text) from public,anon,authenticated;
grant execute on function public.record_wa_sender_success(text,date,integer,text) to service_role;

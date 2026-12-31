-- ============================================================
-- SmartPulse — Phase G: Device Push Tokens, Notification
-- Preferences & Idempotent Push Dispatch Tracking
-- ============================================================

-- ------------------------------------------------------------
-- 1. Device Push Tokens
-- ------------------------------------------------------------

create table if not exists public.device_push_tokens (
  id           uuid primary key default gen_random_uuid(),

  user_id      uuid not null
               references auth.users(id)
               on delete cascade,

  token        text not null
               check (char_length(btrim(token)) between 16 and 512),

  platform     text not null
               check (platform in ('android', 'web')),

  device_label text
               check (device_label is null or char_length(device_label) <= 120),

  is_active    boolean not null default true,

  created_at   timestamptz not null
               default pg_catalog.timezone('utc', pg_catalog.now()),

  updated_at   timestamptz not null
               default pg_catalog.timezone('utc', pg_catalog.now()),

  unique (user_id, token)
);

create index if not exists device_push_tokens_user_active_idx
  on public.device_push_tokens (user_id)
  where is_active = true;

create index if not exists device_push_tokens_token_idx
  on public.device_push_tokens (token);

drop trigger if exists device_push_tokens_set_updated_at
  on public.device_push_tokens;

create trigger device_push_tokens_set_updated_at
  before update on public.device_push_tokens
  for each row execute function public.set_updated_at();

alter table public.device_push_tokens enable row level security;

revoke all on table public.device_push_tokens
  from public, anon, authenticated;

grant select, insert, update, delete on table public.device_push_tokens
  to authenticated;

grant select, insert, update, delete on table public.device_push_tokens
  to service_role;

drop policy if exists "Users can view own push tokens" on public.device_push_tokens;
create policy "Users can view own push tokens"
  on public.device_push_tokens
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can insert own push tokens" on public.device_push_tokens;
create policy "Users can insert own push tokens"
  on public.device_push_tokens
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update own push tokens" on public.device_push_tokens;
create policy "Users can update own push tokens"
  on public.device_push_tokens
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can delete own push tokens" on public.device_push_tokens;
create policy "Users can delete own push tokens"
  on public.device_push_tokens
  for delete
  to authenticated
  using ((select auth.uid()) = user_id);

comment on table public.device_push_tokens is
  'FCM and Web Push device tokens per SmartPulse user. Users manage own tokens; server dispatches via service_role.';

-- ------------------------------------------------------------
-- 2. Notification Preferences
-- ------------------------------------------------------------

create table if not exists public.notification_preferences (
  user_id                 uuid primary key
                          references auth.users(id)
                          on delete cascade,

  push_enabled            boolean not null default true,
  setup_alerts_enabled    boolean not null default true,
  killzone_alerts_enabled boolean not null default false,
  london_killzone         boolean not null default true,
  ny_killzone             boolean not null default true,
  asian_killzone          boolean not null default false,
  high_impact_news_alerts boolean not null default true,

  quiet_hours_start       text
                          check (
                            quiet_hours_start is null
                            or quiet_hours_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
                          ),

  quiet_hours_end         text
                          check (
                            quiet_hours_end is null
                            or quiet_hours_end ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
                          ),

  updated_at              timestamptz not null
                          default pg_catalog.timezone('utc', pg_catalog.now())
);

create index if not exists notification_preferences_push_enabled_idx
  on public.notification_preferences (user_id)
  where push_enabled = true;

drop trigger if exists notification_preferences_set_updated_at
  on public.notification_preferences;

create trigger notification_preferences_set_updated_at
  before update on public.notification_preferences
  for each row execute function public.set_updated_at();

alter table public.notification_preferences enable row level security;

revoke all on table public.notification_preferences
  from public, anon, authenticated;

grant select, insert, update on table public.notification_preferences
  to authenticated;

grant select, insert, update, delete on table public.notification_preferences
  to service_role;

drop policy if exists "Users can view own notification preferences" on public.notification_preferences;
create policy "Users can view own notification preferences"
  on public.notification_preferences
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

drop policy if exists "Users can insert own notification preferences" on public.notification_preferences;
create policy "Users can insert own notification preferences"
  on public.notification_preferences
  for insert
  to authenticated
  with check ((select auth.uid()) = user_id);

drop policy if exists "Users can update own notification preferences" on public.notification_preferences;
create policy "Users can update own notification preferences"
  on public.notification_preferences
  for update
  to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

comment on table public.notification_preferences is
  'Per-user push notification, ICT killzone reminder, and quiet-hours settings.';

-- ------------------------------------------------------------
-- 3. Idempotent Push Dispatch Column on market_alert_events
-- ------------------------------------------------------------

alter table if exists public.market_alert_events
  add column if not exists push_dispatched_at timestamptz;

create index if not exists market_alert_events_undispatched_idx
  on public.market_alert_events (created_at desc)
  where push_dispatched_at is null;

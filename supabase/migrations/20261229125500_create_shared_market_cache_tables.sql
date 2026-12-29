-- ============================================================
-- SmartPulse — Phase C: Shared Market-Data Cache & Rate Limits
-- ============================================================
--
-- Moves process-local market quote cache, OHLC candle cache,
-- 7-day institutional analysis snapshots / AI briefs, and
-- Twelve Data provider rate-limit / credit budget tracking into
-- shared PostgreSQL tables with strict RLS and service-role-only
-- write/read access.
-- ============================================================

-- ============================================================
-- 0. Shared Updated-At Trigger Function (idempotent)
-- ============================================================

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = timezone('utc', now());
  return new;
end;
$$;

-- ============================================================
-- 1. Shared Per-Symbol Quote Cache
-- ============================================================

create table public.market_quote_cache (
  symbol          text primary key
                  check (symbol = upper(btrim(symbol)) and length(symbol) > 0),
  provider        text not null default 'twelve-data',
  name            text not null,
  price           double precision not null
                  check (price > 0),
  bid             double precision,
  ask             double precision,
  change_percent  double precision not null default 0,
  quote_timestamp timestamptz not null,
  fetched_at      timestamptz not null default pg_catalog.timezone('utc', pg_catalog.now()),
  expires_at      timestamptz not null,
  updated_at      timestamptz not null default pg_catalog.timezone('utc', pg_catalog.now()),
  check (expires_at > fetched_at)
);

create index market_quote_cache_expires_at_idx
  on public.market_quote_cache (expires_at);

create trigger market_quote_cache_set_updated_at
  before update on public.market_quote_cache
  for each row execute function public.set_updated_at();

comment on table public.market_quote_cache is
  'Shared per-symbol live market quote cache across serverless instances and background workers.';

-- ============================================================
-- 2. Shared OHLC Candle Cache
-- ============================================================

create table public.market_candle_cache (
  symbol           text not null
                   check (symbol = upper(btrim(symbol)) and length(symbol) > 0),
  interval         text not null
                   check (interval in ('1min', '5min', '15min', '30min', '1h', '2h', '4h', '8h', '1day')),
  outputsize       integer not null
                   check (outputsize between 1 and 5000),
  provider         text not null default 'twelve-data',
  candles          jsonb not null
                   check (jsonb_typeof(candles) = 'array'),
  latest_candle_at timestamptz,
  fetched_at       timestamptz not null default pg_catalog.timezone('utc', pg_catalog.now()),
  expires_at       timestamptz not null,
  updated_at       timestamptz not null default pg_catalog.timezone('utc', pg_catalog.now()),
  primary key (symbol, interval, outputsize),
  check (expires_at > fetched_at)
);

create index market_candle_cache_expires_at_idx
  on public.market_candle_cache (expires_at);

create trigger market_candle_cache_set_updated_at
  before update on public.market_candle_cache
  for each row execute function public.set_updated_at();

comment on table public.market_candle_cache is
  'Shared OHLC candle series cache keyed by (symbol, interval, outputsize) with TTL enforcement.';

-- ============================================================
-- 3. Shared Analysis Snapshot & AI Brief Cache
-- ============================================================

create table public.analysis_snapshot_cache (
  cache_key    text primary key
               check (length(btrim(cache_key)) > 0),
  kind         text not null
               check (kind in ('institutional_snapshot', 'ai_brief')),
  symbol       text not null
               check (symbol = upper(btrim(symbol)) and length(symbol) > 0),
  timeframe    text,
  payload      jsonb not null,
  generated_at timestamptz not null,
  expires_at   timestamptz not null,
  updated_at   timestamptz not null default pg_catalog.timezone('utc', pg_catalog.now()),
  check (expires_at > generated_at)
);

create index analysis_snapshot_cache_symbol_kind_idx
  on public.analysis_snapshot_cache (symbol, kind);

create index analysis_snapshot_cache_expires_at_idx
  on public.analysis_snapshot_cache (expires_at);

create trigger analysis_snapshot_cache_set_updated_at
  before update on public.analysis_snapshot_cache
  for each row execute function public.set_updated_at();

comment on table public.analysis_snapshot_cache is
  'Shared institutional analysis snapshots (7-day study + journal capture) and AI market briefs across instances.';

-- ============================================================
-- 4. Distributed Provider Rate-Limit & Cooldown Tracking
-- ============================================================

create table public.provider_rate_limits (
  provider            text primary key
                      check (length(btrim(provider)) > 0),
  window_started_at   timestamptz not null default pg_catalog.timezone('utc', pg_catalog.now()),
  window_credits_used integer not null default 0
                      check (window_credits_used >= 0),
  credits_per_minute  integer not null default 8
                      check (credits_per_minute > 0),
  cooldown_until      timestamptz,
  last_429_at         timestamptz,
  last_error_message  text,
  updated_at          timestamptz not null default pg_catalog.timezone('utc', pg_catalog.now())
);

create trigger provider_rate_limits_set_updated_at
  before update on public.provider_rate_limits
  for each row execute function public.set_updated_at();

comment on table public.provider_rate_limits is
  'Distributed credit-budget window and HTTP 429 cooldown state per external market-data provider.';

-- ============================================================
-- 5. Atomic Budget & Cooldown RPCs (SECURITY INVOKER, service_role only)
-- ============================================================

create or replace function public.consume_provider_budget(
  p_provider       text,
  p_credits        integer,
  p_limit          integer default 8,
  p_window_seconds integer default 60
)
returns table (
  allowed             boolean,
  retry_after_seconds integer,
  credits_remaining   integer,
  reason              text
)
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_now         timestamptz := pg_catalog.timezone('utc', pg_catalog.now());
  v_limit       integer     := greatest(coalesce(p_limit, 8), 1);
  v_window_secs integer     := greatest(coalesce(p_window_seconds, 60), 1);
  v_row         public.provider_rate_limits%rowtype;
  v_window_end  timestamptz;
begin
  if p_credits is null or p_credits <= 0 then
    return query select true, 0, v_limit, 'ok'::text;
    return;
  end if;

  insert into public.provider_rate_limits (
    provider,
    window_started_at,
    window_credits_used,
    credits_per_minute
  )
  values (
    p_provider,
    v_now,
    0,
    v_limit
  )
  on conflict (provider) do nothing;

  select *
  into v_row
  from public.provider_rate_limits
  where provider = p_provider
  for update;

  -- Active 429 cooldown check takes precedence over window credits.
  if v_row.cooldown_until is not null and v_row.cooldown_until > v_now then
    return query select
      false,
      greatest(1, pg_catalog.ceil(extract(epoch from (v_row.cooldown_until - v_now)))::integer),
      0,
      'cooldown'::text;
    return;
  end if;

  v_window_end := v_row.window_started_at + pg_catalog.make_interval(secs => v_window_secs);

  -- Reset expired window.
  if v_now >= v_window_end then
    v_row.window_started_at := v_now;
    v_row.window_credits_used := 0;
    v_window_end := v_now + pg_catalog.make_interval(secs => v_window_secs);
  end if;

  -- Enforce per-minute credit ceiling.
  if v_row.window_credits_used + p_credits > v_limit then
    return query select
      false,
      greatest(1, pg_catalog.ceil(extract(epoch from (v_window_end - v_now)))::integer),
      greatest(0, v_limit - v_row.window_credits_used),
      'budget_exhausted'::text;
    return;
  end if;

  update public.provider_rate_limits
  set
    window_started_at   = v_row.window_started_at,
    window_credits_used = v_row.window_credits_used + p_credits,
    credits_per_minute  = v_limit
  where provider = p_provider;

  return query select
    true,
    0,
    greatest(0, v_limit - (v_row.window_credits_used + p_credits)),
    'ok'::text;
end;
$$;

create or replace function public.set_provider_cooldown(
  p_provider         text,
  p_cooldown_seconds integer default 60,
  p_error_message    text default null
)
returns timestamptz
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_now      timestamptz := pg_catalog.timezone('utc', pg_catalog.now());
  v_seconds  integer     := greatest(coalesce(p_cooldown_seconds, 60), 1);
  v_until    timestamptz := v_now + pg_catalog.make_interval(secs => v_seconds);
begin
  insert into public.provider_rate_limits (
    provider,
    window_started_at,
    window_credits_used,
    cooldown_until,
    last_429_at,
    last_error_message
  )
  values (
    p_provider,
    v_now,
    0,
    v_until,
    v_now,
    p_error_message
  )
  on conflict (provider) do update
  set
    cooldown_until     = greatest(coalesce(public.provider_rate_limits.cooldown_until, v_now), v_until),
    last_429_at        = v_now,
    last_error_message = coalesce(excluded.last_error_message, public.provider_rate_limits.last_error_message)
  returning cooldown_until into v_until;

  return v_until;
end;
$$;

-- ============================================================
-- 6. Row Level Security & Least-Privilege Grants (service_role only)
-- ============================================================

alter table public.market_quote_cache      enable row level security;
alter table public.market_candle_cache     enable row level security;
alter table public.analysis_snapshot_cache enable row level security;
alter table public.provider_rate_limits    enable row level security;

revoke all on table public.market_quote_cache      from public, anon, authenticated;
revoke all on table public.market_candle_cache     from public, anon, authenticated;
revoke all on table public.analysis_snapshot_cache from public, anon, authenticated;
revoke all on table public.provider_rate_limits    from public, anon, authenticated;

grant select, insert, update, delete on table public.market_quote_cache      to service_role;
grant select, insert, update, delete on table public.market_candle_cache     to service_role;
grant select, insert, update, delete on table public.analysis_snapshot_cache to service_role;
grant select, insert, update, delete on table public.provider_rate_limits    to service_role;

revoke all on function public.consume_provider_budget(text, integer, integer, integer) from public, anon, authenticated;
revoke all on function public.set_provider_cooldown(text, integer, text)               from public, anon, authenticated;

grant execute on function public.consume_provider_budget(text, integer, integer, integer) to service_role;
grant execute on function public.set_provider_cooldown(text, integer, text)               to service_role;

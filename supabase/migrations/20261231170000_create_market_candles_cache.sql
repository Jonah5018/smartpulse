-- ============================================================
-- SmartPulse — Phase F: Persistent SWR Market Candles Cache
-- ============================================================

create table if not exists public.market_candles_cache (
  symbol           text not null
                   check (symbol = upper(btrim(symbol)) and length(symbol) > 0),

  timeframe        text not null
                   check (
                     timeframe in (
                       'M1', 'M5', 'M15', 'M30',
                       'H1', 'H2', 'H4', 'H8', 'D1'
                     )
                   ),

  provider         text not null
                   check (
                     provider in (
                       'twelve-data',
                       'binance',
                       'finnhub',
                       'alpha-vantage',
                       'yahoo-finance'
                     )
                   ),

  -- Normalized ascending OHLCV candle array:
  -- [{ symbol, interval, timestamp, open, high, low, close, volume? }]
  candles          jsonb not null
                   check (
                     jsonb_typeof(candles) = 'array'
                     and jsonb_array_length(candles) > 0
                   ),

  candle_count     integer not null
                   check (candle_count > 0),

  latest_candle_at timestamptz,

  fetched_at       timestamptz not null
                   default pg_catalog.timezone('utc', pg_catalog.now()),

  expires_at       timestamptz not null,

  updated_at       timestamptz not null
                   default pg_catalog.timezone('utc', pg_catalog.now()),

  primary key (symbol, timeframe),
  check (expires_at > fetched_at)
);

create index if not exists market_candles_cache_expires_at_idx
  on public.market_candles_cache (expires_at);

create index if not exists market_candles_cache_provider_idx
  on public.market_candles_cache (provider, fetched_at desc);

drop trigger if exists market_candles_cache_set_updated_at
  on public.market_candles_cache;

create trigger market_candles_cache_set_updated_at
  before update on public.market_candles_cache
  for each row execute function public.set_updated_at();

comment on table public.market_candles_cache is
  'Persistent Stale-While-Revalidate (SWR) OHLCV candle cache keyed by (symbol, timeframe). Authenticated read-only; service_role writes.';

-- ------------------------------------------------------------
-- Strict RLS: SELECT for authenticated users; writes service_role only
-- ------------------------------------------------------------

alter table public.market_candles_cache enable row level security;

revoke all on table public.market_candles_cache
  from public, anon, authenticated;

grant select on table public.market_candles_cache
  to authenticated;

grant select, insert, update, delete on table public.market_candles_cache
  to service_role;

drop policy if exists "Authenticated users can read cached market candles"
  on public.market_candles_cache;

create policy "Authenticated users can read cached market candles"
  on public.market_candles_cache
  for select
  to authenticated
  using (true);

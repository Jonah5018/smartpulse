-- ============================================================
-- SmartPulse — Phase E: Paystack Payment Transactions &
-- Idempotent Subscription Fulfillment
-- ============================================================

-- ------------------------------------------------------------
-- 1. Payment Transactions Ledger
-- ------------------------------------------------------------

create table public.payment_transactions (
  id                         uuid primary key default gen_random_uuid(),

  user_id                    uuid not null
                             references auth.users(id)
                             on delete cascade,

  provider                   text not null default 'paystack'
                             check (provider = 'paystack'),

  reference                  text not null unique
                             check (char_length(reference) between 8 and 128),

  plan                       public.subscription_plan not null,

  usd_amount                 numeric(10, 2) not null
                             check (usd_amount > 0),

  fx_rate                    numeric(14, 6) not null
                             check (fx_rate > 0),

  currency                   text not null default 'NGN'
                             check (
                               currency = upper(btrim(currency))
                               and char_length(currency) = 3
                             ),

  -- Amount in smallest currency unit (kobo for NGN)
  amount_minor               bigint not null
                             check (amount_minor > 0),

  status                     text not null default 'pending'
                             check (
                               status in (
                                 'pending',
                                 'succeeded',
                                 'failed',
                                 'abandoned'
                               )
                             ),

  paystack_transaction_id    text,
  paystack_authorization_url text,
  paystack_access_code       text,
  paystack_channel           text,
  paystack_customer_code     text,

  -- Idempotency marker: set atomically when subscription_entitlements is updated
  entitlement_applied_at     timestamptz,
  paid_at                    timestamptz,

  raw_metadata               jsonb not null default '{}'::jsonb
                             check (jsonb_typeof(raw_metadata) = 'object'),

  created_at                 timestamptz not null
                             default pg_catalog.timezone('utc', pg_catalog.now()),

  updated_at                 timestamptz not null
                             default pg_catalog.timezone('utc', pg_catalog.now())
);

-- Indexes (user billing history + pending reconciliation)
create index payment_transactions_user_created_idx
  on public.payment_transactions (user_id, created_at desc);

create index payment_transactions_pending_idx
  on public.payment_transactions (status, created_at)
  where status = 'pending';

create trigger payment_transactions_set_updated_at
  before update on public.payment_transactions
  for each row execute function public.set_updated_at();

comment on table public.payment_transactions is
  'Idempotent Paystack payment ledger. Users can SELECT own rows; all writes are service_role only.';

-- ------------------------------------------------------------
-- 2. Strict RLS & Grants (SELECT own rows; writes via service_role only)
-- ------------------------------------------------------------

alter table public.payment_transactions enable row level security;

revoke all on table public.payment_transactions
  from public, anon, authenticated;

grant select on table public.payment_transactions
  to authenticated;

grant select, insert, update, delete on table public.payment_transactions
  to service_role;

create policy "Users can view own payment transactions"
  on public.payment_transactions
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- ------------------------------------------------------------
-- 3. Atomic, Idempotent Paystack Fulfillment RPC (service_role only)
-- ------------------------------------------------------------

create or replace function public.fulfill_paystack_transaction(
  p_reference               text,
  p_amount_minor            bigint,
  p_currency                text,
  p_paystack_transaction_id text default null,
  p_paystack_channel        text default null,
  p_paystack_customer_code  text default null,
  p_paid_at                 timestamptz default null
)
returns table (
  applied             boolean,
  already_applied     boolean,
  preserved_permanent boolean,
  entitled_user_id    uuid,
  entitled_plan       public.subscription_plan,
  period_ends_at      timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now           timestamptz := pg_catalog.now();
  v_tx            public.payment_transactions%rowtype;
  v_existing      public.subscription_entitlements%rowtype;
  v_is_admin_perm boolean := false;
  v_period_start  timestamptz;
  v_period_end    timestamptz;
begin
  if p_reference is null or btrim(p_reference) = '' then
    raise exception 'Transaction reference is required';
  end if;

  -- Lock transaction row first
  select *
  into v_tx
  from public.payment_transactions t
  where t.reference = p_reference
  for update;

  if not found then
    raise exception 'Payment transaction not found for reference %', p_reference;
  end if;

  -- Serialize with private.provision_user_access for this user
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext(v_tx.user_id::text)::bigint
  );

  -- Verify settled amount and currency match the initialized charge
  if v_tx.amount_minor <> p_amount_minor
     or upper(btrim(coalesce(p_currency, ''))) <> v_tx.currency then
    raise exception 'Payment amount or currency mismatch for reference %', p_reference;
  end if;

  -- Idempotency guard: if already fulfilled by callback or webhook, return cleanly
  if v_tx.entitlement_applied_at is not null then
    select e.current_period_ends_at
    into v_period_end
    from public.subscription_entitlements e
    where e.user_id = v_tx.user_id;

    return query
    select
      false,
      true,
      false,
      v_tx.user_id,
      v_tx.plan,
      v_period_end;
    return;
  end if;

  -- Mark transaction succeeded
  update public.payment_transactions
  set
    status                  = 'succeeded',
    paystack_transaction_id = coalesce(p_paystack_transaction_id, paystack_transaction_id),
    paystack_channel        = coalesce(p_paystack_channel, paystack_channel),
    paystack_customer_code  = coalesce(p_paystack_customer_code, paystack_customer_code),
    paid_at                 = coalesce(p_paid_at, v_now),
    entitlement_applied_at  = v_now,
    updated_at              = v_now
  where id = v_tx.id;

  -- Guard permanent admin / co-admin rows
  select exists (
    select 1
    from public.admin_roles r
    where r.user_id = v_tx.user_id
      and r.granted_permanent_elite = true
  )
  into v_is_admin_perm;

  select *
  into v_existing
  from public.subscription_entitlements e
  where e.user_id = v_tx.user_id
  for update;

  if v_is_admin_perm or (found and v_existing.is_permanent = true) then
    return query
    select
      true,
      false,
      true,
      v_tx.user_id,
      coalesce(v_existing.plan, 'elite'::public.subscription_plan),
      null::timestamptz;
    return;
  end if;

  -- Compute 30-calendar-day period:
  -- Renewing same active paid plan extends from existing period end;
  -- otherwise starts immediately from now + 30 days.
  if found
     and v_existing.status = 'active'
     and v_existing.plan = v_tx.plan
     and v_existing.current_period_ends_at is not null
     and v_existing.current_period_ends_at > v_now then
    v_period_start := least(coalesce(v_existing.current_period_starts_at, v_now), v_now);
    v_period_end   := v_existing.current_period_ends_at + interval '30 days';
  else
    v_period_start := v_now;
    v_period_end   := v_now + interval '30 days';
  end if;

  insert into public.subscription_entitlements (
    user_id,
    plan,
    status,
    is_permanent,
    subscription_started_at,
    current_period_starts_at,
    current_period_ends_at,
    billing_provider,
    billing_customer_id,
    cancel_at_period_end,
    canceled_at
  )
  values (
    v_tx.user_id,
    v_tx.plan,
    'active',
    false,
    v_now,
    v_period_start,
    v_period_end,
    'paystack',
    p_paystack_customer_code,
    false,
    null
  )
  on conflict (user_id)
  do update set
    plan                     = excluded.plan,
    status                   = 'active',
    is_permanent             = false,
    subscription_started_at  = coalesce(public.subscription_entitlements.subscription_started_at, excluded.subscription_started_at),
    current_period_starts_at = excluded.current_period_starts_at,
    current_period_ends_at   = excluded.current_period_ends_at,
    billing_provider         = 'paystack',
    billing_customer_id      = coalesce(excluded.billing_customer_id, public.subscription_entitlements.billing_customer_id),
    cancel_at_period_end     = false,
    canceled_at              = null,
    updated_at               = v_now;

  return query
  select
    true,
    false,
    false,
    v_tx.user_id,
    v_tx.plan,
    v_period_end;
end;
$$;

revoke all
  on function public.fulfill_paystack_transaction(text, bigint, text, text, text, text, timestamptz)
  from public, anon, authenticated;

grant execute
  on function public.fulfill_paystack_transaction(text, bigint, text, text, text, text, timestamptz)
  to service_role;

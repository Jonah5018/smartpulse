-- ============================================================
-- SmartPulse
-- Owner/Co-Admin Roles, Permanent Elite Access & Automatic
-- 30-Calendar-Day Pro Trial Provisioning
-- ============================================================

create schema if not exists private;

-- ------------------------------------------------------------
-- 1. Admin Role Enum & Table (Strict RLS, No Self-Escalation)
-- ------------------------------------------------------------

do $$
begin
  create type public.admin_role as enum (
    'admin',
    'co_admin'
  );
exception
  when duplicate_object then null;
end
$$;

create table if not exists public.admin_roles (
  id                      uuid primary key default gen_random_uuid(),
  email                   text not null unique
                          check (email = lower(btrim(email)) and position('@' in email) > 1),
  user_id                 uuid unique
                          references auth.users(id)
                          on delete set null,
  role                    public.admin_role not null,
  granted_permanent_elite boolean not null default true,
  notes                   text,
  created_at              timestamptz not null default pg_catalog.timezone('utc', pg_catalog.now()),
  updated_at              timestamptz not null default pg_catalog.timezone('utc', pg_catalog.now())
);

drop trigger if exists admin_roles_set_updated_at on public.admin_roles;

create trigger admin_roles_set_updated_at
  before update on public.admin_roles
  for each row execute function public.set_updated_at();

alter table public.admin_roles enable row level security;

revoke all on table public.admin_roles from public, anon, authenticated;
grant select on table public.admin_roles to authenticated;
grant select, insert, update, delete on table public.admin_roles to service_role;

drop policy if exists "Users can view own admin role" on public.admin_roles;

create policy "Users can view own admin role"
  on public.admin_roles
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

comment on table public.admin_roles is
  'Privileged platform roles (admin/owner and co_admin). Writable only via migrations or service_role.';

-- ------------------------------------------------------------
-- 2. Permanent Access Support on subscription_entitlements
-- ------------------------------------------------------------

alter table public.subscription_entitlements
  add column if not exists is_permanent boolean not null default false;

alter table public.subscription_entitlements
  drop constraint if exists entitlement_permanent_consistency;

alter table public.subscription_entitlements
  add constraint entitlement_permanent_consistency
  check (
    not is_permanent
    or (
      status = 'active'
      and current_period_ends_at is null
    )
  );

grant select, insert, update, delete
  on table public.subscription_entitlements
  to service_role;

-- ------------------------------------------------------------
-- 3. Canonical Idempotent Access Provisioner (Private)
-- ------------------------------------------------------------

create or replace function private.provision_user_access(
  p_user_id            uuid,
  p_email              text,
  p_email_confirmed_at timestamptz
)
returns public.subscription_entitlements
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now                 timestamptz := pg_catalog.now();
  v_email               text        := lower(btrim(coalesce(p_email, '')));
  v_admin_role          public.admin_roles%rowtype;
  v_existing            public.subscription_entitlements%rowtype;
  v_entitlement         public.subscription_entitlements%rowtype;
  v_trial_start         timestamptz;
  v_trial_end           timestamptz;
begin
  if p_user_id is null then
    raise exception 'User id is required';
  end if;

  -- Serialize provisioning per user across concurrent triggers/RPCs.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext(p_user_id::text)::bigint
  );

  -- 1. Check Owner / Co-Admin role (match by user_id, or by verified email).
  select *
  into v_admin_role
  from public.admin_roles r
  where r.user_id = p_user_id
     or (
       v_email <> ''
       and r.email = v_email
       and p_email_confirmed_at is not null
     )
  order by (r.user_id = p_user_id) desc
  limit 1
  for update;

  if found then
    if v_admin_role.user_id is null then
      update public.admin_roles
      set
        user_id    = p_user_id,
        updated_at = v_now
      where id = v_admin_role.id;
    end if;

    if v_admin_role.granted_permanent_elite then
      insert into public.subscription_entitlements (
        user_id,
        plan,
        status,
        is_permanent,
        subscription_started_at,
        current_period_starts_at,
        current_period_ends_at,
        billing_provider,
        cancel_at_period_end,
        canceled_at
      )
      values (
        p_user_id,
        'elite',
        'active',
        true,
        v_now,
        v_now,
        null,
        'internal_admin',
        false,
        null
      )
      on conflict (user_id)
      do update
      set
        plan                     = 'elite',
        status                   = 'active',
        is_permanent             = true,
        subscription_started_at  = coalesce(public.subscription_entitlements.subscription_started_at, excluded.subscription_started_at),
        current_period_starts_at = coalesce(public.subscription_entitlements.current_period_starts_at, excluded.current_period_starts_at),
        current_period_ends_at   = null,
        billing_provider         = 'internal_admin',
        cancel_at_period_end     = false,
        canceled_at              = null,
        updated_at               = v_now
      returning *
      into v_entitlement;

      return v_entitlement;
    end if;
  end if;

  -- 2. Idempotent retry path: if this user already received their one-time trial,
  --    return the existing entitlement without extending trial_ends_at.
  perform 1
  from private.trial_issuance_log l
  where l.user_id = p_user_id;

  if found then
    select *
    into v_entitlement
    from public.subscription_entitlements
    where user_id = p_user_id;

    if found then
      return v_entitlement;
    end if;
  end if;

  -- 3. Lock existing entitlement if present and preserve active/trial state.
  select *
  into v_existing
  from public.subscription_entitlements
  where user_id = p_user_id
  for update;

  if found then
    if v_existing.is_permanent
       or (
         v_existing.status = 'active'
         and v_existing.current_period_ends_at is not null
         and v_existing.current_period_ends_at > v_now
       ) then
      return v_existing;
    end if;

    if v_existing.trial_started_at is not null
       and v_existing.trial_ends_at is not null
       and v_existing.trial_plan is not null then
      insert into private.trial_issuance_log (
        user_id,
        entitlement_id,
        trial_plan,
        trial_started_at,
        trial_ends_at
      )
      values (
        p_user_id,
        v_existing.id,
        v_existing.trial_plan,
        v_existing.trial_started_at,
        v_existing.trial_ends_at
      )
      on conflict (user_id) do nothing;

      return v_existing;
    end if;

    if v_existing.trial_started_at is not null
       or v_existing.trial_ends_at is not null then
      return v_existing;
    end if;
  end if;

  -- 4. Issue exactly 30 calendar days of Pro access.
  v_trial_start := v_now;
  v_trial_end   := v_trial_start + interval '30 days';

  insert into public.subscription_entitlements (
    user_id,
    plan,
    status,
    is_permanent,
    trial_plan,
    trial_started_at,
    trial_ends_at
  )
  values (
    p_user_id,
    'pro',
    'trialing',
    false,
    'pro',
    v_trial_start,
    v_trial_end
  )
  on conflict (user_id)
  do update
  set
    plan             = 'pro',
    status           = 'trialing',
    is_permanent     = false,
    trial_plan       = 'pro',
    trial_started_at = excluded.trial_started_at,
    trial_ends_at    = excluded.trial_ends_at,
    updated_at       = v_now
  returning *
  into v_entitlement;

  insert into private.trial_issuance_log (
    user_id,
    entitlement_id,
    trial_plan,
    trial_started_at,
    trial_ends_at
  )
  values (
    p_user_id,
    v_entitlement.id,
    'pro',
    v_trial_start,
    v_trial_end
  )
  on conflict (user_id) do nothing;

  return v_entitlement;
end;
$$;

revoke all
  on function private.provision_user_access(uuid, text, timestamptz)
  from public, anon, authenticated;

grant execute
  on function private.provision_user_access(uuid, text, timestamptz)
  to service_role;

-- ------------------------------------------------------------
-- 4. Update public.start_pro_trial() (Idempotent for All Users & Admins)
-- ------------------------------------------------------------

create or replace function public.start_pro_trial()
returns public.subscription_entitlements
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id            uuid := auth.uid();
  v_email              text;
  v_email_confirmed_at timestamptz;
  v_existing           public.subscription_entitlements%rowtype;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  select u.email, u.email_confirmed_at
  into v_email, v_email_confirmed_at
  from auth.users u
  where u.id = v_user_id;

  if not found then
    raise exception 'Authentication required';
  end if;

  -- If already provisioned (e.g. via auth.users signup trigger), return idempotently
  -- or upgrade to permanent Elite if email is now confirmed for a seeded admin role.
  select *
  into v_existing
  from public.subscription_entitlements
  where user_id = v_user_id;

  if not found and v_email_confirmed_at is null then
    raise exception 'Email verification is required before starting a trial';
  end if;

  return private.provision_user_access(
    v_user_id,
    v_email,
    v_email_confirmed_at
  );
end;
$$;

revoke all on function public.start_pro_trial() from public;
revoke execute on function public.start_pro_trial() from anon;
grant execute on function public.start_pro_trial() to authenticated;

-- ------------------------------------------------------------
-- 5. Triggers on auth.users & public.admin_roles
-- ------------------------------------------------------------

create or replace function private.handle_auth_user_access_sync()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
     and new.email is not distinct from old.email
     and new.email_confirmed_at is not distinct from old.email_confirmed_at then
    return new;
  end if;

  perform private.provision_user_access(
    new.id,
    new.email,
    new.email_confirmed_at
  );

  return new;
end;
$$;

revoke all
  on function private.handle_auth_user_access_sync()
  from public, anon, authenticated;

drop trigger if exists on_auth_user_provision_access on auth.users;

create trigger on_auth_user_provision_access
  after insert or update of email, email_confirmed_at
  on auth.users
  for each row
  execute function private.handle_auth_user_access_sync();

create or replace function private.handle_admin_role_sync()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user record;
begin
  if not new.granted_permanent_elite then
    return new;
  end if;

  select u.id, u.email, u.email_confirmed_at
  into v_user
  from auth.users u
  where (new.user_id is not null and u.id = new.user_id)
     or (
       lower(btrim(coalesce(u.email, ''))) = new.email
       and u.email_confirmed_at is not null
     )
  limit 1;

  if found then
    perform private.provision_user_access(
      v_user.id,
      v_user.email,
      v_user.email_confirmed_at
    );
  end if;

  return new;
end;
$$;

revoke all
  on function private.handle_admin_role_sync()
  from public, anon, authenticated;

drop trigger if exists on_admin_role_sync_entitlement on public.admin_roles;

create trigger on_admin_role_sync_entitlement
  after insert or update of email, role, granted_permanent_elite
  on public.admin_roles
  for each row
  execute function private.handle_admin_role_sync();

-- ------------------------------------------------------------
-- 6. Seed Owner & Co-Admin Roles + Idempotent Backfill
-- ------------------------------------------------------------

insert into public.admin_roles (email, role, granted_permanent_elite, notes)
values
  ('jonahnwofoke@gmail.com',   'admin',    true, 'Platform owner — permanent Elite access'),
  ('jonahsmith5018@gmail.com', 'co_admin', true, 'Platform co-admin — permanent Elite access')
on conflict (email)
do update set
  role                    = excluded.role,
  granted_permanent_elite = true,
  notes                   = excluded.notes,
  updated_at              = pg_catalog.timezone('utc', pg_catalog.now());

do $$
declare
  v_user record;
begin
  -- Immediately upgrade seeded admin / co_admin accounts if already registered & confirmed.
  for v_user in
    select u.id, u.email, u.email_confirmed_at
    from auth.users u
    join public.admin_roles r
      on r.user_id = u.id
      or (
        lower(btrim(coalesce(u.email, ''))) = r.email
        and u.email_confirmed_at is not null
      )
  loop
    perform private.provision_user_access(
      v_user.id,
      v_user.email,
      v_user.email_confirmed_at
    );
  end loop;

  -- Backfill any existing non-admin users who have never received an entitlement
  -- or trial log (heals existing accounts stuck on "No active plan" without
  -- extending already-issued or expired trials).
  for v_user in
    select u.id, u.email, u.email_confirmed_at
    from auth.users u
    where not exists (
      select 1
      from public.subscription_entitlements e
      where e.user_id = u.id
    )
    and not exists (
      select 1
      from private.trial_issuance_log l
      where l.user_id = u.id
    )
  loop
    perform private.provision_user_access(
      v_user.id,
      v_user.email,
      v_user.email_confirmed_at
    );
  end loop;
end
$$;

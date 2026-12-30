begin;

-- 1. Confirmed owner account automatically links admin_roles and gets permanent Elite.
insert into auth.users (id, email, email_confirmed_at)
values (
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'jonahnwofoke@gmail.com',
  now()
);

do $$
declare
  v_role public.admin_roles%rowtype;
  v_ent  public.subscription_entitlements%rowtype;
begin
  select * into v_role from public.admin_roles where email = 'jonahnwofoke@gmail.com';
  if v_role.user_id <> 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' or v_role.role <> 'admin' then
    raise exception 'Owner role was not linked properly';
  end if;

  select * into v_ent from public.subscription_entitlements where user_id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  if v_ent.plan <> 'elite' or v_ent.status <> 'active' or not v_ent.is_permanent or v_ent.current_period_ends_at is not null then
    raise exception 'Owner did not receive permanent elite entitlement';
  end if;
end $$;

-- 2. Unconfirmed co-admin signup must NOT claim co_admin / elite until email is verified.
insert into auth.users (id, email, email_confirmed_at)
values (
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  'jonahsmith5018@gmail.com',
  null
);

do $$
declare
  v_role public.admin_roles%rowtype;
  v_ent  public.subscription_entitlements%rowtype;
begin
  select * into v_role from public.admin_roles where email = 'jonahsmith5018@gmail.com';
  if v_role.user_id is not null then
    raise exception 'Unconfirmed signup improperly claimed co_admin role';
  end if;

  select * into v_ent from public.subscription_entitlements where user_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  if v_ent.plan <> 'pro' or v_ent.status <> 'trialing' or v_ent.is_permanent then
    raise exception 'Unconfirmed co-admin did not start on standard pro trial';
  end if;
end $$;

-- Confirm co-admin email -> automatically upgrades to permanent Elite and links user_id.
update auth.users
set email_confirmed_at = now()
where id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

do $$
declare
  v_role public.admin_roles%rowtype;
  v_ent  public.subscription_entitlements%rowtype;
begin
  select * into v_role from public.admin_roles where email = 'jonahsmith5018@gmail.com';
  if v_role.user_id <> 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' or v_role.role <> 'co_admin' then
    raise exception 'Verified co-admin was not linked';
  end if;

  select * into v_ent from public.subscription_entitlements where user_id = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  if v_ent.plan <> 'elite' or v_ent.status <> 'active' or not v_ent.is_permanent or v_ent.current_period_ends_at is not null then
    raise exception 'Verified co-admin was not upgraded to permanent elite';
  end if;
end $$;

-- 3. Standard new user receives an automatic 30-calendar-day Pro trial upon signup.
insert into auth.users (id, email, email_confirmed_at)
values (
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  'trader@example.com',
  now()
);

do $$
declare
  v_ent public.subscription_entitlements%rowtype;
  v_log private.trial_issuance_log%rowtype;
begin
  select * into v_ent from public.subscription_entitlements where user_id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  if v_ent.plan <> 'pro' or v_ent.status <> 'trialing' or v_ent.is_permanent then
    raise exception 'Standard user did not receive pro trial';
  end if;
  if v_ent.trial_ends_at <> v_ent.trial_started_at + interval '30 days' then
    raise exception 'Trial duration is not exactly 30 days';
  end if;

  select * into v_log from private.trial_issuance_log where user_id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  if not found then
    raise exception 'Trial issuance log row missing';
  end if;
end $$;

-- 4. Calling start_pro_trial() as owner returns permanent elite without error or downgrade.
set local role authenticated;
select set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);

do $$
declare
  v_ent public.subscription_entitlements%rowtype;
begin
  select * into v_ent from public.start_pro_trial();
  if v_ent.plan <> 'elite' or v_ent.status <> 'active' or not v_ent.is_permanent then
    raise exception 'start_pro_trial downgraded owner';
  end if;
end $$;

-- 5. Calling start_pro_trial() as standard user is idempotent and cannot escalate roles or entitlements.
select set_config('request.jwt.claim.sub', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', true);

do $$
declare
  v_before timestamptz;
  v_after  timestamptz;
begin
  select trial_ends_at into v_before from public.subscription_entitlements where user_id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  select trial_ends_at into v_after from public.start_pro_trial();
  if v_after <> v_before then
    raise exception 'start_pro_trial altered existing trial_ends_at';
  end if;

  if exists (select 1 from public.admin_roles) then
    raise exception 'Standard user could view other users admin_roles rows';
  end if;

  begin
    insert into public.admin_roles (email, user_id, role)
    values ('trader@example.com', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', 'admin');
    raise exception 'Standard user escalated into admin_roles';
  exception
    when insufficient_privilege then null;
  end;

  begin
    update public.subscription_entitlements
    set plan = 'elite', status = 'active', is_permanent = true
    where user_id = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    raise exception 'Standard user mutated subscription_entitlements';
  exception
    when insufficient_privilege then null;
  end;
end $$;

-- 6. Owner can read their own admin_roles row (and only their own).
select set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);

do $$
begin
  if (select count(*) from public.admin_roles) <> 1 then
    raise exception 'Owner should see exactly their own admin_roles row';
  end if;
end $$;

rollback;

-- =============================================================================
--  CUSTOMER ACCOUNTS AND REWARD POINTS
-- =============================================================================
--
--  Idempotent, like every migration here: safe to run again.
--
--  What it adds
--    • customers: one row per shopper account (auth.users), with the points
--      balance. Shoppers can read only their own row; nobody can write to it
--      directly — points move only through the functions and triggers below.
--    • reward_events: the history behind every balance (sign-up bonus, points
--      earned, used, given back). Same visibility as customers.
--    • orders: which account placed the order, the points it used (and the
--      discount they gave), and the points it earns once completed.
--
--  How points move, all inside the database so a balance can never disagree
--  with its history:
--    • placing an order that uses points takes them off the balance, or the
--      order is refused if the balance is too low;
--    • cancelling or discarding that order gives them back; re-opening it
--      takes them again;
--    • marking an order completed adds the points it earns, exactly once.
--
--  The amounts themselves (how many points a purchase earns, what they are
--  worth) are worked out by the website from the store's settings and stored
--  on the order when it is placed, so changing the rates later never changes
--  what an existing order earns.
-- =============================================================================

-- --------------------------------------------------------------- customers

create table if not exists public.customers (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  email      text not null default '' check (length(email) <= 200),
  name       text not null default '' check (length(name) <= 80),
  points     integer not null default 0 check (points >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.customers enable row level security;

drop trigger if exists customers_updated_at on public.customers;
create trigger customers_updated_at before update on public.customers
  for each row execute function public.set_updated_at();

drop policy if exists "customers see their own account" on public.customers;
create policy "customers see their own account" on public.customers
  for select to authenticated using (user_id = (select auth.uid()) or public.is_admin());

-- ----------------------------------------------------------- reward events

create table if not exists public.reward_events (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.customers (user_id) on delete cascade,
  kind         text not null check (kind in ('signup', 'earned', 'redeemed', 'returned', 'reclaimed')),
  -- Signed: positive adds to the balance, negative takes from it.
  points       integer not null,
  -- No foreign key: an order deleted later must not erase the history.
  order_id     uuid,
  order_number bigint,
  created_at   timestamptz not null default now()
);

create index if not exists reward_events_user_idx on public.reward_events (user_id, created_at desc);
-- One sign-up bonus per account, and an order earns its points only once.
create unique index if not exists reward_events_one_signup on public.reward_events (user_id) where kind = 'signup';
create unique index if not exists reward_events_one_earning on public.reward_events (order_id) where kind = 'earned';

alter table public.reward_events enable row level security;

drop policy if exists "customers see their own rewards" on public.reward_events;
create policy "customers see their own rewards" on public.reward_events
  for select to authenticated using (user_id = (select auth.uid()) or public.is_admin());

-- ------------------------------------------------------------------ orders

alter table public.orders add column if not exists customer_id uuid references public.customers (user_id) on delete set null;
alter table public.orders add column if not exists points_redeemed integer not null default 0 check (points_redeemed >= 0);
alter table public.orders add column if not exists points_discount numeric(12, 2) not null default 0 check (points_discount >= 0);
alter table public.orders add column if not exists points_to_earn integer not null default 0 check (points_to_earn >= 0);
-- Whether the points used were given back (cancelled) and whether the points
-- earned were added (completed). Kept by the triggers below, never by hand.
alter table public.orders add column if not exists points_returned boolean not null default false;
alter table public.orders add column if not exists points_credited boolean not null default false;

create index if not exists orders_customer_idx on public.orders (customer_id, created_at desc);

-- ------------------------------------------------------------- functions

-- Creates the account row for a new shopper and adds the sign-up bonus, once.
-- Called by the website's server (secret key) right after a sign-up.
create or replace function public.create_customer(p_user_id uuid, p_email text, p_name text, p_bonus integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_bonus integer := greatest(0, least(coalesce(p_bonus, 0), 100000));
  v_inserted integer;
begin
  insert into public.customers (user_id, email, name)
  values (p_user_id, left(lower(trim(coalesce(p_email, ''))), 200), left(trim(coalesce(p_name, '')), 80))
  on conflict (user_id) do nothing;

  if v_bonus > 0 then
    insert into public.reward_events (user_id, kind, points)
    values (p_user_id, 'signup', v_bonus)
    on conflict do nothing;
    get diagnostics v_inserted = row_count;
    if v_inserted > 0 then
      update public.customers set points = points + v_bonus where user_id = p_user_id;
    end if;
  end if;
end;
$$;

revoke all on function public.create_customer(uuid, text, text, integer) from public, anon, authenticated;
grant execute on function public.create_customer(uuid, text, text, integer) to service_role;

-- Takes `p_points` from a balance, or refuses when there are not enough.
create or replace function public.take_points(p_user_id uuid, p_points integer, p_message text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.customers set points = points - p_points
   where user_id = p_user_id and points >= p_points;
  if not found then
    raise exception '%', p_message using errcode = 'P0001';
  end if;
end;
$$;

revoke all on function public.take_points(uuid, integer, text) from public, anon, authenticated;

-- A new order: only an account's own order can use or earn points, and the
-- points it uses leave the balance in the same step.
create or replace function public.orders_rewards_on_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.customer_id is null then
    new.points_redeemed := 0;
    new.points_discount := 0;
    new.points_to_earn := 0;
  end if;
  new.points_returned := false;
  new.points_credited := false;
  if new.points_redeemed = 0 then
    new.points_discount := 0;
  end if;

  if new.points_redeemed > 0 then
    perform public.take_points(new.customer_id, new.points_redeemed, 'not enough points');
    insert into public.reward_events (user_id, kind, points, order_id, order_number)
    values (new.customer_id, 'redeemed', -new.points_redeemed, new.id, new.number);
  end if;
  return new;
end;
$$;

drop trigger if exists orders_rewards_insert on public.orders;
create trigger orders_rewards_insert before insert on public.orders
  for each row execute function public.orders_rewards_on_insert();

-- An order moving along: give points back on cancel, take them again on
-- re-open, and add the points earned on completion.
create or replace function public.orders_rewards_on_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now  text := to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_closed text[] := array['cancelled', 'discarded'];
begin
  if new.customer_id is null or new.status = old.status then
    return new;
  end if;

  -- Cancelled or discarded: the points it used go back to the customer.
  if new.status = any (v_closed) and not (old.status = any (v_closed))
     and new.points_redeemed > 0 and not new.points_returned then
    update public.customers set points = points + new.points_redeemed where user_id = new.customer_id;
    insert into public.reward_events (user_id, kind, points, order_id, order_number)
    values (new.customer_id, 'returned', new.points_redeemed, new.id, new.number);
    new.points_returned := true;
    new.events := new.events || jsonb_build_array(jsonb_build_object(
      'at', v_now, 'kind', 'note', 'by', 'system',
      'note', format('%s reward points returned to the customer.', new.points_redeemed)));
  end if;

  -- Re-opened: take those points again, or refuse if they were spent since.
  if old.status = any (v_closed) and not (new.status = any (v_closed)) and new.points_returned then
    perform public.take_points(new.customer_id, new.points_redeemed,
      'The customer has already used the points this order gave back, so it can''t be re-opened. Place a new order instead.');
    insert into public.reward_events (user_id, kind, points, order_id, order_number)
    values (new.customer_id, 'reclaimed', -new.points_redeemed, new.id, new.number);
    new.points_returned := false;
    new.events := new.events || jsonb_build_array(jsonb_build_object(
      'at', v_now, 'kind', 'note', 'by', 'system',
      'note', format('%s reward points used again for this order.', new.points_redeemed)));
  end if;

  -- Completed: the customer earns this order's points, exactly once.
  if new.status = 'completed' and new.points_to_earn > 0 and not new.points_credited then
    update public.customers set points = points + new.points_to_earn where user_id = new.customer_id;
    insert into public.reward_events (user_id, kind, points, order_id, order_number)
    values (new.customer_id, 'earned', new.points_to_earn, new.id, new.number);
    new.points_credited := true;
    new.events := new.events || jsonb_build_array(jsonb_build_object(
      'at', v_now, 'kind', 'note', 'by', 'system',
      'note', format('%s reward points added to the customer''s account.', new.points_to_earn)));
  end if;

  return new;
end;
$$;

drop trigger if exists orders_rewards_status on public.orders;
create trigger orders_rewards_status before update of status on public.orders
  for each row execute function public.orders_rewards_on_status();

-- A deleted order (an unsent WhatsApp handoff, say) never keeps the points it
-- was holding: they go back to the customer first.
create or replace function public.orders_rewards_on_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.customer_id is not null and old.points_redeemed > 0 and not old.points_returned then
    update public.customers set points = points + old.points_redeemed where user_id = old.customer_id;
    insert into public.reward_events (user_id, kind, points, order_id, order_number)
    values (old.customer_id, 'returned', old.points_redeemed, old.id, old.number);
  end if;
  return old;
end;
$$;

drop trigger if exists orders_rewards_delete on public.orders;
create trigger orders_rewards_delete before delete on public.orders
  for each row execute function public.orders_rewards_on_delete();

-- ------------------------------------------------------------------ access

grant select on public.customers, public.reward_events to authenticated;
grant all on public.customers, public.reward_events to service_role;

-- Nobody but the functions above changes an account or its history.
revoke all on public.customers, public.reward_events from anon;
revoke insert, update, delete, truncate on public.customers, public.reward_events from authenticated;

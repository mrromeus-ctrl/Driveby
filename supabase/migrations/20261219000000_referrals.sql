-- =============================================================================
--  REFER A FRIEND
-- =============================================================================
--
--  Idempotent, like every migration here: safe to run again.
--
--  What it adds
--    • customers.referral_code: a personal code for every account (made for
--      existing accounts too). A friend types it at checkout, or opens the
--      shared link, for money off their first order.
--    • orders: who referred the order and the points they earn for it, and
--      every order's customer keys (account, email, phone) so "first order"
--      can be checked quickly.
--    • checks as an order with a referral code is saved: referrals are on,
--      the code belongs to a real account, it isn't the shopper's own, and
--      the shopper has no earlier order (cancelled ones don't count).
--    • when that order is marked completed, the friend who shared the code
--      gets their points, exactly once (a 'referral' entry in their history).
--
--  The discount itself is worked out by the website from the settings, like
--  every other price; the code and amount are stored like a discount code's.
-- =============================================================================

-- ------------------------------------------------------------ the codes

alter table public.customers add column if not exists referral_code text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'customers_referral_code_check') then
    alter table public.customers add constraint customers_referral_code_check
      check (referral_code is null or referral_code ~ '^[A-Z0-9]{6,12}$');
  end if;
end;
$$;

create unique index if not exists customers_referral_code_idx on public.customers (referral_code);

/** A new random code nobody has yet: 7 characters, no look-alikes (0/O, 1/I/L). */
create or replace function public.new_referral_code()
returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  v_code text;
begin
  loop
    v_code := '';
    for i in 1..7 loop
      v_code := v_code || substr(v_alphabet, 1 + floor(random() * length(v_alphabet))::integer, 1);
    end loop;
    exit when not exists (select 1 from public.customers where referral_code = v_code);
  end loop;
  return v_code;
end;
$$;

create or replace function public.customers_referral_code()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.referral_code is null then
    new.referral_code := public.new_referral_code();
  end if;
  return new;
end;
$$;

drop trigger if exists customers_referral_code on public.customers;
create trigger customers_referral_code before insert on public.customers
  for each row execute function public.customers_referral_code();

update public.customers set referral_code = public.new_referral_code() where referral_code is null;

-- ------------------------------------------------------------- the orders

alter table public.orders add column if not exists customer_keys text[] not null default '{}';
alter table public.orders add column if not exists referrer_id uuid references public.customers (user_id) on delete set null;
alter table public.orders add column if not exists referral_points integer not null default 0 check (referral_points >= 0);
alter table public.orders add column if not exists referral_credited boolean not null default false;

update public.orders set customer_keys = public.order_customer_keys(customer_id, customer)
 where customer_keys = '{}';

create index if not exists orders_customer_keys_idx on public.orders using gin (customer_keys);

alter table public.reward_events drop constraint if exists reward_events_kind_check;
alter table public.reward_events add constraint reward_events_kind_check
  check (kind in ('signup', 'earned', 'redeemed', 'returned', 'reclaimed', 'referral'));
create unique index if not exists reward_events_one_referral on public.reward_events (order_id) where kind = 'referral';

-- Every order remembers who placed it, as "first order" compares it.
create or replace function public.orders_customer_keys()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.customer_keys := public.order_customer_keys(new.customer_id, new.customer);
  return new;
end;
$$;

drop trigger if exists orders_customer_keys on public.orders;
create trigger orders_customer_keys before insert or update of customer, customer_id on public.orders
  for each row execute function public.orders_customer_keys();

-- A discount code's trigger clears the discount of an order without a code;
-- an order with a referral code keeps it.
create or replace function public.orders_discount_on_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  c public.discount_codes;
  keys text[];
begin
  new.discount_returned := false;
  if new.discount_code_id is null then
    if new.referrer_id is null then
      new.discount_code := null;
      new.discount_amount := 0;
    end if;
    return new;
  end if;

  select * into c from public.discount_codes where id = new.discount_code_id for update;
  if not found or not c.active then
    raise exception 'discount code not valid' using errcode = 'P0001';
  end if;
  if c.expires_at is not null and c.expires_at <= now() then
    raise exception 'discount code expired' using errcode = 'P0001';
  end if;
  if c.min_subtotal is not null and new.subtotal < c.min_subtotal then
    raise exception 'discount code minimum not met' using errcode = 'P0001';
  end if;
  if c.max_uses is not null and c.uses >= c.max_uses then
    raise exception 'discount code used up' using errcode = 'P0001';
  end if;

  keys := public.order_customer_keys(new.customer_id, new.customer);
  if c.once_per_customer and exists (
    select 1 from public.discount_redemptions r where r.code_id = c.id and r.customer_keys && keys
  ) then
    raise exception 'discount code already used by this customer' using errcode = 'P0001';
  end if;

  update public.discount_codes set uses = uses + 1 where id = c.id;
  new.discount_code := c.code;
  return new;
end;
$$;

create or replace function public.orders_referral_on_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  r public.customers;
  v_keys text[];
begin
  new.referral_credited := false;
  if new.referrer_id is null then
    new.referral_points := 0;
    return new;
  end if;
  if new.discount_code_id is not null then
    raise exception 'referral code can''t be combined with a discount code' using errcode = 'P0001';
  end if;

  if coalesce((select data #>> '{rewards,referralsEnabled}' from public.store_settings where id = 1), 'false') <> 'true' then
    raise exception 'referral code not valid' using errcode = 'P0001';
  end if;
  select * into r from public.customers where user_id = new.referrer_id;
  if not found or r.referral_code is distinct from new.discount_code then
    raise exception 'referral code not valid' using errcode = 'P0001';
  end if;

  v_keys := public.order_customer_keys(new.customer_id, new.customer);
  if cardinality(v_keys) = 0 then
    raise exception 'referral code not valid' using errcode = 'P0001';
  end if;
  if v_keys && array_remove(array['u:' || r.user_id::text,
                                  case when r.email <> '' then 'e:' || lower(r.email) end], null) then
    raise exception 'referral code is the customer''s own' using errcode = 'P0001';
  end if;

  -- One friend's first order at a time, so two at once can't both count.
  perform pg_advisory_xact_lock(hashtextextended('referral-first-order:' || k, 0))
     from unnest(v_keys) as k order by k;
  if exists (
    select 1 from public.orders o
     where o.customer_keys && v_keys and o.status not in ('cancelled', 'discarded')
  ) then
    raise exception 'referral code first order only' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists orders_referral_insert on public.orders;
create trigger orders_referral_insert before insert on public.orders
  for each row execute function public.orders_referral_on_insert();

-- Completed: the friend who shared the code gets their points, exactly once.
create or replace function public.orders_referral_on_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now text := to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_inserted integer;
begin
  if new.status <> 'completed' or old.status = 'completed' or new.referrer_id is null
     or new.referral_points <= 0 or new.referral_credited then
    return new;
  end if;
  insert into public.reward_events (user_id, kind, points, order_id, order_number)
  values (new.referrer_id, 'referral', new.referral_points, new.id, new.number)
  on conflict do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted > 0 then
    update public.customers set points = points + new.referral_points where user_id = new.referrer_id;
    new.events := new.events || jsonb_build_array(jsonb_build_object(
      'at', v_now, 'kind', 'note', 'by', 'system',
      'note', format('%s referral points added to the account of the customer who shared the code.', new.referral_points)));
  end if;
  new.referral_credited := true;
  return new;
end;
$$;

drop trigger if exists orders_referral_status on public.orders;
create trigger orders_referral_status before update of status on public.orders
  for each row execute function public.orders_referral_on_status();

-- ------------------------------------------------------------------ access

revoke all on function public.new_referral_code() from public, anon, authenticated;
revoke all on function public.customers_referral_code() from public, anon, authenticated;
revoke all on function public.orders_customer_keys() from public, anon, authenticated;
revoke all on function public.orders_discount_on_insert() from public, anon, authenticated;
revoke all on function public.orders_referral_on_insert() from public, anon, authenticated;
revoke all on function public.orders_referral_on_status() from public, anon, authenticated;

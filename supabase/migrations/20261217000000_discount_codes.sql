-- =============================================================================
--  DISCOUNT CODES
-- =============================================================================
--
--  Idempotent, like every migration here: safe to run again.
--
--  What it adds
--    • discount_codes: the codes the owner creates in the dashboard — percent
--      off, an amount off, or free delivery — with optional limits: a minimum
--      order, an expiry date, a total number of uses, once per customer.
--      Only admins can see or change them; shoppers never read this table
--      (the website checks a typed code on the server).
--    • discount_redemptions: which order used which code, and who placed it
--      (account, email and phone), for "once per customer".
--    • orders: the code an order used and the amount it took off.
--
--  The limits are enforced here, as the order is saved, so two shoppers
--  racing for the last use can't both get it. Cancelling an order gives its
--  use back; re-opening it takes the use again. The amount itself is worked
--  out by the website from the code and the cart, like every other price.
-- =============================================================================

create table if not exists public.discount_codes (
  id                uuid primary key default gen_random_uuid(),
  code              text not null unique check (code ~ '^[A-Z0-9_-]{3,30}$'),
  kind              text not null check (kind in ('percent', 'amount', 'free_shipping')),
  -- Percent: 1–100. Amount: money off. Free delivery: unused (0).
  value             numeric(12, 2) not null default 0 check (value >= 0),
  min_subtotal      numeric(12, 2) check (min_subtotal is null or min_subtotal >= 0),
  expires_at        timestamptz,
  max_uses          integer check (max_uses is null or max_uses > 0),
  once_per_customer boolean not null default false,
  uses              integer not null default 0 check (uses >= 0),
  active            boolean not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  check (kind <> 'percent' or (value > 0 and value <= 100)),
  check (kind <> 'amount' or value > 0)
);

alter table public.discount_codes enable row level security;

drop trigger if exists discount_codes_updated_at on public.discount_codes;
create trigger discount_codes_updated_at before update on public.discount_codes
  for each row execute function public.set_updated_at();

drop policy if exists "admins manage discount codes" on public.discount_codes;
create policy "admins manage discount codes" on public.discount_codes
  for all to authenticated using (public.is_admin()) with check (public.is_admin());

create table if not exists public.discount_redemptions (
  order_id      uuid primary key references public.orders (id) on delete cascade,
  code_id       uuid not null references public.discount_codes (id) on delete cascade,
  -- 'u:<account id>', 'e:<email>', 'p:<phone digits>' — whichever the order has.
  customer_keys text[] not null default '{}',
  created_at    timestamptz not null default now()
);

create index if not exists discount_redemptions_code_idx on public.discount_redemptions (code_id);
create index if not exists discount_redemptions_keys_idx on public.discount_redemptions using gin (customer_keys);

alter table public.discount_redemptions enable row level security;

drop policy if exists "admins read discount redemptions" on public.discount_redemptions;
create policy "admins read discount redemptions" on public.discount_redemptions
  for select to authenticated using (public.is_admin());

-- ------------------------------------------------------------------ orders

alter table public.orders add column if not exists discount_code_id uuid references public.discount_codes (id) on delete set null;
alter table public.orders add column if not exists discount_code text check (discount_code is null or length(discount_code) <= 30);
alter table public.orders add column if not exists discount_amount numeric(12, 2) not null default 0 check (discount_amount >= 0);
alter table public.orders add column if not exists discount_returned boolean not null default false;

/** Who placed an order, as "once per customer" compares it. */
create or replace function public.order_customer_keys(p_customer_id uuid, p_customer jsonb)
returns text[]
language sql
immutable
set search_path = ''
as $$
  select array_remove(array[
    case when p_customer_id is not null then 'u:' || p_customer_id::text end,
    case when coalesce(trim(p_customer ->> 'email'), '') <> '' then 'e:' || lower(trim(p_customer ->> 'email')) end,
    case when length(regexp_replace(coalesce(p_customer ->> 'phone', ''), '\D', '', 'g')) >= 6
         then 'p:' || regexp_replace(p_customer ->> 'phone', '\D', '', 'g') end
  ], null)
$$;

-- A new order with a code: check every limit and take one use, in one step.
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
    new.discount_code := null;
    new.discount_amount := 0;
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

drop trigger if exists orders_discount_insert on public.orders;
create trigger orders_discount_insert before insert on public.orders
  for each row execute function public.orders_discount_on_insert();

-- The redemption row needs the order's id, so it is written after the insert.
create or replace function public.orders_discount_after_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.discount_code_id is not null then
    insert into public.discount_redemptions (order_id, code_id, customer_keys)
    values (new.id, new.discount_code_id, public.order_customer_keys(new.customer_id, new.customer))
    on conflict (order_id) do nothing;
  end if;
  return null;
end;
$$;

drop trigger if exists orders_discount_after_insert on public.orders;
create trigger orders_discount_after_insert after insert on public.orders
  for each row execute function public.orders_discount_after_insert();

-- Cancelled: the use goes back (and the customer may use the code again).
-- Re-opened: it is taken again.
create or replace function public.orders_discount_on_status()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.discount_code_id is null or new.status = old.status then
    return new;
  end if;
  if new.status = 'cancelled' and not old.discount_returned then
    update public.discount_codes set uses = greatest(uses - 1, 0) where id = new.discount_code_id;
    delete from public.discount_redemptions where order_id = new.id;
    new.discount_returned := true;
  elsif old.status = 'cancelled' and old.discount_returned then
    update public.discount_codes set uses = uses + 1 where id = new.discount_code_id;
    insert into public.discount_redemptions (order_id, code_id, customer_keys)
    values (new.id, new.discount_code_id, public.order_customer_keys(new.customer_id, new.customer))
    on conflict (order_id) do nothing;
    new.discount_returned := false;
  end if;
  return new;
end;
$$;

drop trigger if exists orders_discount_status on public.orders;
create trigger orders_discount_status before update of status on public.orders
  for each row execute function public.orders_discount_on_status();

-- Deleted (only orders that never became sales can be): the use goes back.
create or replace function public.orders_discount_on_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.discount_code_id is not null and not old.discount_returned then
    update public.discount_codes set uses = greatest(uses - 1, 0) where id = old.discount_code_id;
  end if;
  return old;
end;
$$;

drop trigger if exists orders_discount_delete on public.orders;
create trigger orders_discount_delete before delete on public.orders
  for each row execute function public.orders_discount_on_delete();

revoke all on function public.orders_discount_on_insert() from public, anon, authenticated;
revoke all on function public.orders_discount_after_insert() from public, anon, authenticated;
revoke all on function public.orders_discount_on_status() from public, anon, authenticated;
revoke all on function public.orders_discount_on_delete() from public, anon, authenticated;

-- ------------------------------------------------------------------ access

grant select, insert, update, delete on public.discount_codes to authenticated;
grant select on public.discount_redemptions to authenticated;
grant all on public.discount_codes, public.discount_redemptions to service_role;
revoke all on public.discount_codes, public.discount_redemptions from anon;
revoke insert, update, delete, truncate on public.discount_redemptions from authenticated;
revoke truncate on public.discount_codes from authenticated;

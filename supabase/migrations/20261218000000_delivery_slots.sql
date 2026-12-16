-- =============================================================================
--  DELIVERY TIME SLOTS
-- =============================================================================
--
--  Idempotent, like every migration here: safe to run again.
--
--  What it adds
--    • orders: the delivery or pickup window a shopper chose at checkout
--      (none = as soon as possible).
--    • a check as each order is saved: when the store limits how many orders
--      fit in one window (Settings → Delivery times), an order for a window
--      that is already full is refused, even if two shoppers pick its last
--      place at the same moment. Cancelled and discarded orders free their
--      place.
--
--  Which windows exist (hours, days, time zone) is worked out by the website
--  from the store's settings, like every other price and rule.
-- =============================================================================

alter table public.orders add column if not exists delivery_slot_start timestamptz;
alter table public.orders add column if not exists delivery_slot_end timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'orders_delivery_slot_check') then
    alter table public.orders add constraint orders_delivery_slot_check check (
      (delivery_slot_start is null and delivery_slot_end is null)
      or (delivery_slot_start is not null and delivery_slot_end is not null
          and delivery_slot_end > delivery_slot_start
          and delivery_slot_end <= delivery_slot_start + interval '1 day'));
  end if;
end;
$$;

create index if not exists orders_delivery_slot_idx on public.orders (delivery_slot_start)
  where delivery_slot_start is not null;

create or replace function public.orders_slot_on_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_capacity integer;
  v_booked   integer;
begin
  if new.delivery_slot_start is null then
    return new;
  end if;

  select case when jsonb_typeof(data #> '{slots,capacity}') = 'number'
              then (data #>> '{slots,capacity}')::integer end
    into v_capacity
    from public.store_settings where id = 1;
  if v_capacity is null then
    return new;
  end if;

  -- One order at a time per window, so the count below can't go stale.
  perform pg_advisory_xact_lock(hashtextextended('delivery-slot:' || new.delivery_slot_start::text, 0));
  select count(*) into v_booked
    from public.orders
   where delivery_slot_start = new.delivery_slot_start
     and status not in ('cancelled', 'discarded');
  if v_booked >= v_capacity then
    raise exception 'time slot full' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

drop trigger if exists orders_slot_insert on public.orders;
create trigger orders_slot_insert before insert on public.orders
  for each row execute function public.orders_slot_on_insert();

revoke all on function public.orders_slot_on_insert() from public, anon, authenticated;

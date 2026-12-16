-- =============================================================================
--  WISHLIST (saved products)
-- =============================================================================
--
--  Idempotent, like every migration here: safe to run again.
--
--  What it adds
--    • wishlist_items: one row per product a shopper account has saved.
--      Shoppers read, add and remove only their own rows, and can save only
--      published products. Admins can read every row, for the "saved by"
--      counts in the dashboard. Nobody else sees anything.
--    • wishlist_counts(): how many accounts saved each product, for the
--      dashboard (an admin sees all rows, so the counts are store-wide).
--
--  Guests keep their saved products in their own browser; the website moves
--  them into the account when they log in. Deleting a product or an account
--  removes its rows.
-- =============================================================================

create table if not exists public.wishlist_items (
  user_id    uuid not null references public.customers (user_id) on delete cascade,
  product_id uuid not null references public.products (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, product_id)
);

create index if not exists wishlist_items_product_idx on public.wishlist_items (product_id);

alter table public.wishlist_items enable row level security;

drop policy if exists "customers see their own saved products" on public.wishlist_items;
create policy "customers see their own saved products" on public.wishlist_items
  for select to authenticated using (user_id = (select auth.uid()) or public.is_admin());

drop policy if exists "customers save published products" on public.wishlist_items;
create policy "customers save published products" on public.wishlist_items
  for insert to authenticated with check (
    user_id = (select auth.uid())
    and exists (select 1 from public.products p where p.id = product_id and p.status = 'active')
  );

drop policy if exists "customers remove their own saved products" on public.wishlist_items;
create policy "customers remove their own saved products" on public.wishlist_items
  for delete to authenticated using (user_id = (select auth.uid()));

grant select, insert, delete on public.wishlist_items to authenticated;
grant all on public.wishlist_items to service_role;
revoke all on public.wishlist_items from anon;
revoke update, truncate on public.wishlist_items from authenticated;

-- ------------------------------------------------------------------ counts

create or replace function public.wishlist_counts()
returns table (product_id uuid, saves bigint)
language sql
stable
security invoker
set search_path = public
as $$
  select w.product_id, count(*)::bigint as saves
  from public.wishlist_items w
  group by w.product_id
$$;

revoke all on function public.wishlist_counts() from public, anon;
grant execute on function public.wishlist_counts() to authenticated, service_role;

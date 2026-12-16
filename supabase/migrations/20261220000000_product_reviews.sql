-- =============================================================================
--  PRODUCT REVIEWS
-- =============================================================================
--
--  Idempotent, like every migration here: safe to run again.
--
--  What it adds
--    • product_reviews: a star rating (1–5) and a comment per customer and
--      product. Each review waits for the owner's approval in the dashboard;
--      only approved ones are shown in the shop (the website reads them on
--      the server). The name shown is the customer's first name and initial.
--    • submit_review(): the only way a customer writes a review. It checks,
--      as the customer, that they have a completed order with that product.
--      Writing again replaces their review and sends it back for approval.
--
--  Customers can read their own reviews; admins can read, approve, hide and
--  delete all of them. Nobody else reads the table directly.
-- =============================================================================

create table if not exists public.product_reviews (
  id          uuid primary key default gen_random_uuid(),
  product_id  uuid not null references public.products (id) on delete cascade,
  customer_id uuid not null references public.customers (user_id) on delete cascade,
  rating      smallint not null check (rating between 1 and 5),
  body        text not null default '' check (length(body) <= 2000),
  author      text not null check (length(author) between 1 and 40),
  status      text not null default 'pending' check (status in ('pending', 'approved', 'hidden')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (product_id, customer_id)
);

create index if not exists product_reviews_product_idx on public.product_reviews (product_id, status, created_at desc);
create index if not exists product_reviews_status_idx on public.product_reviews (status, created_at desc);

alter table public.product_reviews enable row level security;

drop trigger if exists product_reviews_updated_at on public.product_reviews;
create trigger product_reviews_updated_at before update on public.product_reviews
  for each row execute function public.set_updated_at();

drop policy if exists "customers read their reviews, admins all" on public.product_reviews;
create policy "customers read their reviews, admins all" on public.product_reviews
  for select to authenticated using (customer_id = (select auth.uid()) or public.is_admin());
drop policy if exists "admins moderate reviews" on public.product_reviews;
create policy "admins moderate reviews" on public.product_reviews
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists "admins delete reviews" on public.product_reviews;
create policy "admins delete reviews" on public.product_reviews
  for delete to authenticated using (public.is_admin());

/** "Cara Mendes" → "Cara M." — what the shop shows as a review's author. */
create or replace function public.review_author(p_name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when coalesce(trim(p_name), '') = '' then 'Customer'
    when position(' ' in trim(p_name)) = 0 then left(trim(p_name), 40)
    else left(split_part(trim(p_name), ' ', 1), 36) || ' ' ||
         upper(left(regexp_replace(trim(p_name), '^.*\s', ''), 1)) || '.'
  end
$$;

/** Whether the signed-in customer has a completed order with this product. */
create or replace function public.can_review(p_product_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.orders o
     where o.customer_id = (select auth.uid())
       and o.status = 'completed'
       and o.items @> jsonb_build_array(jsonb_build_object('productId', p_product_id::text))
  )
$$;

create or replace function public.submit_review(p_product_id uuid, p_rating integer, p_body text)
returns public.product_reviews
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_name text;
  v_review public.product_reviews;
begin
  if v_user is null then
    raise exception 'sign in to review' using errcode = 'P0001';
  end if;
  if p_rating is null or p_rating not between 1 and 5 then
    raise exception 'rating must be 1 to 5' using errcode = 'P0001';
  end if;
  if not public.can_review(p_product_id) then
    raise exception 'only customers who bought this product can review it' using errcode = 'P0001';
  end if;
  select name into v_name from public.customers where user_id = v_user;

  insert into public.product_reviews (product_id, customer_id, rating, body, author)
  values (p_product_id, v_user, p_rating, left(trim(coalesce(p_body, '')), 2000), public.review_author(v_name))
  on conflict (product_id, customer_id) do update
    set rating = excluded.rating, body = excluded.body, author = excluded.author,
        status = 'pending', created_at = now()
  returning * into v_review;
  return v_review;
end;
$$;

-- ------------------------------------------------------------------ access

grant select, update, delete on public.product_reviews to authenticated;
grant all on public.product_reviews to service_role;
revoke all on public.product_reviews from anon;

revoke all on function public.can_review(uuid) from public, anon;
grant execute on function public.can_review(uuid) to authenticated, service_role;
revoke all on function public.submit_review(uuid, integer, text) from public, anon;
grant execute on function public.submit_review(uuid, integer, text) to authenticated;

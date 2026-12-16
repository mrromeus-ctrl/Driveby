import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { PGlite, type Transaction } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Runs every migration in supabase/migrations against a real Postgres (PGlite, in-process) with
 * the parts of Supabase it relies on stubbed in: the anon / authenticated /
 * service_role roles, auth.uid() and auth.jwt() reading the request claims,
 * auth.users, and the storage tables. Then it checks every row-level security
 * rule and function from the point of view of each kind of caller.
 */

const SUPABASE_STUB = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;

  create schema auth;
  create table auth.users (id uuid primary key, email text not null);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create function auth.jwt() returns jsonb language sql stable as
    $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  grant usage on schema auth to anon, authenticated, service_role;
  grant select on auth.users to service_role;

  create schema storage;
  create table storage.buckets (
    id text primary key, name text, public boolean,
    file_size_limit bigint, allowed_mime_types text[]
  );
  create table storage.objects (
    id uuid primary key default gen_random_uuid(),
    bucket_id text references storage.buckets (id), name text
  );
  alter table storage.objects enable row level security;
  grant usage on schema storage to anon, authenticated, service_role;
  grant all on storage.objects to anon, authenticated, service_role;

  -- Supabase's default grants on the public schema; RLS does the restricting.
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
`;

const migrations = path.join(__dirname, "migrations");
const schema = readdirSync(migrations)
  .filter((file) => file.endsWith(".sql"))
  .sort()
  .map((file) => readFileSync(path.join(migrations, file), "utf8"))
  .join("\n");

const ADMIN = "00000000-0000-4000-8000-00000000a001";
const SHOPPER = "00000000-0000-4000-8000-00000000b001";
const CATEGORY = "00000000-0000-4000-8000-0000000c0001";
const HIDDEN_CATEGORY = "00000000-0000-4000-8000-0000000c0002";
const COLLECTION = "00000000-0000-4000-8000-0000000d0001";
const PRODUCT = "00000000-0000-4000-8000-0000000e0001";
const DRAFT = "00000000-0000-4000-8000-0000000e0002";

type Role = "anon" | "authenticated" | "service_role";

let db: PGlite;

async function as<T>(
  role: Role,
  userId: string | null,
  run: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.exec(`set local role ${role}`);
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [userId ?? ""]);
    await tx.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify(userId ? { sub: userId, email: userId === ADMIN ? "owner@shop.example" : "x@y.example" } : {}),
    ]);
    return run(tx);
  });
}

/** Resolves to the error message, or "" when the statement succeeded. */
async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return "";
  } catch (error) {
    return (error as Error).message;
  }
}

const variants = (stock: number) =>
  JSON.stringify([
    { id: "v-black", optionValues: ["Black"], price: 30, compareAtPrice: null, sku: "", stock, available: true, imageId: null },
    { id: "v-sand", optionValues: ["Sand"], price: 30, compareAtPrice: null, sku: "", stock, available: true, imageId: null },
  ]);

async function insertOrder(status: string, items: unknown[], hash = "hash-1"): Promise<string> {
  const result = await as("service_role", null, (tx) =>
    tx.query<{ id: string; number: number }>(
      `insert into public.orders (channel, status, payment_method, currency, items, subtotal, total, customer, access_token_hash)
       values ('web', $1, 'cod', 'USD', $2::jsonb, 60, 60, '{"name":"A"}'::jsonb, $3) returning id, number`,
      [status, JSON.stringify(items), hash],
    ),
  );
  return result.rows[0].id;
}

beforeAll(async () => {
  db = new PGlite();
  await db.exec(SUPABASE_STUB);
  await db.exec(schema);
  // Idempotent: a second run upgrades in place without errors or data loss.
  await db.exec(schema);

  await db.query("insert into auth.users (id, email) values ($1, 'owner@shop.example'), ($2, 'shopper@mail.example')", [ADMIN, SHOPPER]);
  await db.exec("select public.grant_admin('Owner@Shop.example')");

  await db.query(
    `insert into public.categories (id, slug, name, visible) values ($1, 'audio', 'Audio', true), ($2, 'secret', 'Secret', false)`,
    [CATEGORY, HIDDEN_CATEGORY],
  );
  await db.query(`insert into public.collections (id, slug, name) values ($1, 'gifts', 'Gifts')`, [COLLECTION]);
  await db.query(
    `insert into public.products (id, slug, name, status, category_id, collection_ids, variants, track_inventory)
     values ($1, 'speaker', 'Speaker', 'active', $3, array[$4]::uuid[], $5::jsonb, true),
            ($2, 'draft-lamp', 'Draft Lamp', 'draft', null, '{}', $5::jsonb, false)`,
    [PRODUCT, DRAFT, CATEGORY, COLLECTION, variants(5)],
  );
}, 60_000);

afterAll(async () => {
  await db?.close();
});

describe("what shoppers (anon) can see", () => {
  it("reads settings, visible groupings and published products only", async () => {
    await as("anon", null, async (tx) => {
      expect((await tx.query("select id from public.store_settings")).rows).toHaveLength(1);
      expect((await tx.query<{ slug: string }>("select slug from public.categories")).rows.map((r) => r.slug)).toEqual(["audio"]);
      expect((await tx.query<{ slug: string }>("select slug from public.products")).rows.map((r) => r.slug)).toEqual(["speaker"]);
    });
    // Not even an empty answer: the table is closed to the public role.
    expect(await failure(as("anon", null, (tx) => tx.query("select user_id from public.admin_users")))).toMatch(
      /permission denied/,
    );
  });

  it("can never read or write orders", async () => {
    await insertOrder("received", [{ productId: PRODUCT, variantId: "v-black", quantity: 1 }]);
    expect(await failure(as("anon", null, (tx) => tx.query("select id from public.orders")))).toMatch(/permission denied/);
    expect(
      await failure(
        as("anon", null, (tx) =>
          tx.query(
            `insert into public.orders (channel, status, payment_method, currency, items, subtotal, total, customer, access_token_hash)
             values ('web','received','cod','USD','[{}]',1,1,'{}','x')`,
          ),
        ),
      ),
    ).toMatch(/permission denied/);
  });

  it("cannot change the catalog or the settings", async () => {
    for (const statement of [
      "update public.products set name = 'Hacked' returning id",
      "update public.store_settings set data = '{\"x\":1}' returning id",
      "insert into public.categories (slug, name) values ('x', 'X')",
      "delete from public.collections",
      "truncate public.products",
    ]) {
      expect(await failure(as("anon", null, (tx) => tx.query(statement))), statement).toMatch(/permission denied/);
    }
  });
});

describe("a signed-in user who is not an admin", () => {
  it("has no more power than a shopper", async () => {
    await as("authenticated", SHOPPER, async (tx) => {
      expect((await tx.query("update public.products set name = 'Hacked' returning id")).rows).toHaveLength(0);
      expect((await tx.query("select id from public.orders")).rows).toHaveLength(0);
      expect((await tx.query("select id from public.products where status = 'draft'")).rows).toHaveLength(0);
    });
    expect(
      await failure(as("authenticated", SHOPPER, (tx) => tx.query("select public.grant_admin('shopper@mail.example')"))),
    ).toMatch(/permission denied/);
    expect(
      await failure(
        as("authenticated", SHOPPER, (tx) =>
          tx.query("select public.admin_transition_order($1, 'received', 'confirmed', 1, '')", [PRODUCT]),
        ),
      ),
    ).toMatch(/not allowed/);
  });

  it("cannot upload files", async () => {
    expect(
      await failure(
        as("authenticated", SHOPPER, (tx) =>
          tx.query("insert into storage.objects (bucket_id, name) values ('store-media', 'x.jpg')"),
        ),
      ),
    ).toMatch(/row-level security/);
  });
});

describe("an admin", () => {
  it("sees and edits everything in the catalog", async () => {
    await as("authenticated", ADMIN, async (tx) => {
      expect((await tx.query("select id from public.products")).rows).toHaveLength(2);
      expect((await tx.query("select id from public.categories")).rows).toHaveLength(2);
      const renamed = await tx.query("update public.products set name = 'Speaker Mini' where id = $1 returning updated_at", [PRODUCT]);
      expect(renamed.rows).toHaveLength(1);
      await tx.query("update public.store_settings set data = '{\"store\":{\"name\":\"Halden\"}}' where id = 1");
    });
  });

  it("uploads only into the store bucket", async () => {
    await as("authenticated", ADMIN, (tx) =>
      tx.query("insert into storage.objects (bucket_id, name) values ('store-media', 'products/a.webp')"),
    );
    await db.exec("insert into storage.buckets (id, name, public) values ('other', 'other', false) on conflict do nothing");
    expect(
      await failure(
        as("authenticated", ADMIN, (tx) => tx.query("insert into storage.objects (bucket_id, name) values ('other', 'a.webp')")),
      ),
    ).toMatch(/row-level security/);
  });

  it("cannot rewrite an order directly — only through the functions", async () => {
    const id = await insertOrder("received", [{ productId: PRODUCT, variantId: "v-black", quantity: 1 }]);
    expect(
      await failure(as("authenticated", ADMIN, (tx) => tx.query("update public.orders set total = 0 where id = $1", [id]))),
    ).toMatch(/permission denied/);
  });

  it("confirms an order and takes its stock exactly once, then returns it on cancel", async () => {
    const id = await insertOrder("received", [
      { productId: PRODUCT, variantId: "v-black", quantity: 2 },
      { productId: null, variantId: null, quantity: 1 },
    ]);
    const stockOf = async () =>
      (
        await db.query<{ stock: number }>(
          "select (v ->> 'stock')::int as stock from public.products, jsonb_array_elements(variants) v where id = $1 and v ->> 'id' = 'v-black'",
          [PRODUCT],
        )
      ).rows[0].stock;

    const before = await stockOf();
    const confirmed = await as("authenticated", ADMIN, (tx) =>
      tx.query<{ order: { status: string; stock_reserved: boolean; access_token_hash?: string } }>(
        "select public.admin_transition_order($1, 'received', 'confirmed', 1, 'Called the customer') as order",
        [id],
      ),
    );
    expect(confirmed.rows[0].order).toMatchObject({ status: "confirmed", stock_reserved: true });
    expect(confirmed.rows[0].order.access_token_hash).toBeUndefined();
    expect(await stockOf()).toBe(before - 2);

    // A stale second click is refused instead of reserving again.
    expect(
      await failure(
        as("authenticated", ADMIN, (tx) => tx.query("select public.admin_transition_order($1, 'received', 'confirmed', 1, '')", [id])),
      ),
    ).toMatch(/conflict/);

    await as("authenticated", ADMIN, (tx) =>
      tx.query("select public.admin_transition_order($1, 'confirmed', 'cancelled', -1, '')", [id]),
    );
    expect(await stockOf()).toBe(before);

    const history = await db.query<{ events: { kind: string; by: string }[] }>("select events from public.orders where id = $1", [id]);
    expect(history.rows[0].events.map((event) => event.kind)).toEqual(["stock", "status", "stock", "status"]);
    expect(history.rows[0].events[1].by).toBe("owner@shop.example");
  });

  it("refuses impossible steps, like a handoff straight to confirmed", async () => {
    const id = await insertOrder("opened", [{ productId: PRODUCT, variantId: "v-black", quantity: 1 }]);
    expect(
      await failure(
        as("authenticated", ADMIN, (tx) => tx.query("select public.admin_transition_order($1, 'opened', 'confirmed', 1, '')", [id])),
      ),
    ).toMatch(/not possible/);
  });

  it("records payment changes and keeps the note", async () => {
    const id = await insertOrder("confirmed", [{ productId: PRODUCT, variantId: "v-sand", quantity: 1 }]);
    const result = await as("authenticated", ADMIN, (tx) =>
      tx.query<{ order: { payment_status: string; internal_note: string; events: { kind: string }[] } }>(
        "select public.admin_update_order($1, 'paid', 'Paid in cash') as order",
        [id],
      ),
    );
    expect(result.rows[0].order).toMatchObject({ payment_status: "paid", internal_note: "Paid in cash" });
    expect(result.rows[0].order.events.at(-1)?.kind).toBe("payment");
  });

  it("may delete only orders that never became sales", async () => {
    const open = await insertOrder("confirmed", [{ productId: PRODUCT, variantId: "v-sand", quantity: 1 }]);
    const handoff = await insertOrder("opened", [{ productId: PRODUCT, variantId: "v-sand", quantity: 1 }]);
    await as("authenticated", ADMIN, async (tx) => {
      expect((await tx.query("delete from public.orders where id = $1 returning id", [open])).rows).toHaveLength(0);
      expect((await tx.query("delete from public.orders where id = $1 returning id", [handoff])).rows).toHaveLength(1);
    });
  });

  it("manages collection membership and order atomically", async () => {
    await as("authenticated", ADMIN, async (tx) => {
      await tx.query("select public.admin_set_collection_products($1, array[$2]::uuid[])", [COLLECTION, DRAFT]);
      const rows = await tx.query<{ slug: string }>("select slug from public.products where $1 = any(collection_ids) order by slug", [COLLECTION]);
      expect(rows.rows.map((row) => row.slug)).toEqual(["draft-lamp"]);
      await tx.query("select public.admin_reorder('category', array[$1, $2]::uuid[])", [HIDDEN_CATEGORY, CATEGORY]);
      const order = await tx.query<{ slug: string }>("select slug from public.categories order by sort_order");
      expect(order.rows.map((row) => row.slug)).toEqual(["secret", "audio"]);
    });
  });

  it("removes a deleted collection from every product", async () => {
    await as("authenticated", ADMIN, (tx) => tx.query("delete from public.collections where id = $1", [COLLECTION]));
    const rows = await db.query<{ n: number }>("select count(*)::int as n from public.products where $1 = any(collection_ids)", [COLLECTION]);
    expect(rows.rows[0].n).toBe(0);
  });
});

describe("the website's server (secret key)", () => {
  it("numbers orders from 1001", async () => {
    const rows = await db.query<{ number: number }>("select min(number)::int as number from public.orders");
    expect(rows.rows[0].number).toBe(1001);
  });

  it("marks a WhatsApp handoff as opened only with the right token, and never further", async () => {
    const id = await insertOrder("prepared", [{ productId: PRODUCT, variantId: "v-black", quantity: 1 }], "right-hash");
    const wrong = await as("service_role", null, (tx) =>
      tx.query<{ ok: boolean }>("select public.mark_whatsapp_opened($1, 'wrong') as ok", [id]),
    );
    expect(wrong.rows[0].ok).toBe(false);
    await as("service_role", null, (tx) => tx.query("select public.mark_whatsapp_opened($1, 'right-hash')", [id]));
    await as("service_role", null, (tx) => tx.query("select public.mark_whatsapp_opened($1, 'right-hash')", [id]));
    const status = await db.query<{ status: string; events: unknown[] }>("select status, events from public.orders where id = $1", [id]);
    expect(status.rows[0].status).toBe("opened");
    expect(status.rows[0].events).toHaveLength(1);

    expect(
      await failure(as("anon", null, (tx) => tx.query("select public.mark_whatsapp_opened($1, 'right-hash')", [id]))),
    ).toMatch(/permission denied/);
  });
});

describe("customer accounts and reward points", () => {
  const CUSTOMER = "00000000-0000-4000-8000-00000000c001";

  async function balance(): Promise<number> {
    return (await db.query<{ points: number }>("select points from public.customers where user_id = $1", [CUSTOMER])).rows[0].points;
  }

  async function insertRewardOrder(status: string, redeemed: number, toEarn: number): Promise<{ id: string; number: number }> {
    const result = await as("service_role", null, (tx) =>
      tx.query<{ id: string; number: number }>(
        `insert into public.orders (channel, status, payment_method, currency, items, subtotal, total, customer, access_token_hash,
                                    customer_id, points_redeemed, points_discount, points_to_earn)
         values ('web', $1, 'cod', 'USD', '[{"productId":null,"variantId":null,"quantity":1}]'::jsonb, 60, 55, '{"name":"C"}'::jsonb, 'h',
                 $2, $3, $4, $5) returning id, number`,
        [status, CUSTOMER, redeemed, redeemed > 0 ? 5 : 0, toEarn],
      ),
    );
    return result.rows[0];
  }

  const move = (id: string, from: string, to: string) =>
    as("authenticated", ADMIN, (tx) => tx.query("select public.admin_transition_order($1, $2, $3, 0, '')", [id, from, to]));

  beforeAll(async () => {
    await db.query("insert into auth.users (id, email) values ($1, 'customer@mail.example')", [CUSTOMER]);
  });

  it("creates an account with its sign-up bonus exactly once, only from the server", async () => {
    expect(
      await failure(as("authenticated", CUSTOMER, (tx) => tx.query("select public.create_customer($1, 'c@x', 'C', 999)", [CUSTOMER]))),
    ).toMatch(/permission denied/);
    await as("service_role", null, (tx) => tx.query("select public.create_customer($1, 'Customer@Mail.example', 'Cara', 150)", [CUSTOMER]));
    await as("service_role", null, (tx) => tx.query("select public.create_customer($1, 'Customer@Mail.example', 'Cara', 150)", [CUSTOMER]));
    expect(await balance()).toBe(150);
  });

  it("lets a customer read only their own account and history, and change neither", async () => {
    const own = await as("authenticated", CUSTOMER, (tx) => tx.query<{ points: number }>("select points from public.customers"));
    expect(own.rows).toEqual([{ points: 150 }]);
    const other = await as("authenticated", SHOPPER, (tx) => tx.query("select * from public.customers"));
    expect(other.rows).toHaveLength(0);
    const history = await as("authenticated", SHOPPER, (tx) => tx.query("select * from public.reward_events"));
    expect(history.rows).toHaveLength(0);
    expect(
      await failure(as("authenticated", CUSTOMER, (tx) => tx.query("update public.customers set points = 1000000 where user_id = $1", [CUSTOMER]))),
    ).toMatch(/permission denied/);
    expect(
      await failure(
        as("authenticated", CUSTOMER, (tx) => tx.query("insert into public.reward_events (user_id, kind, points) values ($1, 'earned', 500)", [CUSTOMER])),
      ),
    ).toMatch(/permission denied/);
    expect(await failure(as("anon", null, (tx) => tx.query("select * from public.customers")))).toMatch(/permission denied/);
    const admin = await as("authenticated", ADMIN, (tx) => tx.query("select * from public.customers"));
    expect(admin.rows).toHaveLength(1);
  });

  it("takes points when an order uses them, and refuses an order the balance can't cover", async () => {
    const order = await insertRewardOrder("received", 100, 55);
    expect(await balance()).toBe(50);
    const events = await db.query<{ kind: string; points: number; order_number: number }>(
      "select kind, points, order_number::int from public.reward_events where order_id = $1",
      [order.id],
    );
    expect(events.rows).toEqual([{ kind: "redeemed", points: -100, order_number: order.number }]);

    expect(await failure(insertRewardOrder("received", 100, 0))).toMatch(/not enough points/);
    expect(await balance()).toBe(50);
  });

  it("gives points back on cancel, takes them again on re-open, and credits earnings once on completion", async () => {
    const order = await insertRewardOrder("received", 0, 40);
    await move(order.id, "received", "confirmed");
    await move(order.id, "confirmed", "fulfilled");
    await move(order.id, "fulfilled", "completed");
    expect(await balance()).toBe(90);

    const used = await insertRewardOrder("received", 50, 10);
    expect(await balance()).toBe(40);
    await move(used.id, "received", "cancelled");
    expect(await balance()).toBe(90);
    await move(used.id, "cancelled", "received");
    expect(await balance()).toBe(40);

    const notes = await db.query<{ events: { kind: string; by: string }[] }>("select events from public.orders where id = $1", [used.id]);
    expect(notes.rows[0].events.filter((event) => event.kind === "note" && event.by === "system")).toHaveLength(2);
  });

  it("refuses to re-open a cancelled order whose returned points were spent", async () => {
    const order = await insertRewardOrder("received", 40, 0);
    await move(order.id, "received", "cancelled");
    await insertRewardOrder("received", 40, 0);
    expect(await balance()).toBe(0);
    expect(await failure(move(order.id, "cancelled", "received"))).toMatch(/already used the points/);
    const status = await db.query<{ status: string }>("select status from public.orders where id = $1", [order.id]);
    expect(status.rows[0].status).toBe("cancelled");
  });

  it("returns held points when an unsent handoff is deleted", async () => {
    await as("service_role", null, (tx) => tx.query("update public.customers set points = 30 where user_id = $1", [CUSTOMER]));
    const order = await insertRewardOrder("prepared", 30, 0);
    expect(await balance()).toBe(0);
    await as("authenticated", ADMIN, (tx) => tx.query("delete from public.orders where id = $1", [order.id]));
    expect(await balance()).toBe(30);
  });

  it("never lets a guest order use or earn points", async () => {
    const result = await as("service_role", null, (tx) =>
      tx.query<{ points_redeemed: number; points_to_earn: number }>(
        `insert into public.orders (channel, status, payment_method, currency, items, subtotal, total, customer, access_token_hash,
                                    points_redeemed, points_discount, points_to_earn)
         values ('web', 'received', 'cod', 'USD', '[{}]'::jsonb, 60, 60, '{}'::jsonb, 'h', 500, 25, 60)
         returning points_redeemed, points_to_earn`,
      ),
    );
    expect(result.rows[0]).toEqual({ points_redeemed: 0, points_to_earn: 0 });
  });
});

describe("wishlist", () => {
  const SAVER = "00000000-0000-4000-8000-00000000c002";
  const OTHER = "00000000-0000-4000-8000-00000000c003";

  beforeAll(async () => {
    await db.query("insert into auth.users (id, email) values ($1, 'saver@mail.example'), ($2, 'other@mail.example')", [SAVER, OTHER]);
    await as("service_role", null, (tx) => tx.query("select public.create_customer($1, 'saver@mail.example', 'S', 0)", [SAVER]));
    await as("service_role", null, (tx) => tx.query("select public.create_customer($1, 'other@mail.example', 'O', 0)", [OTHER]));
  });

  const save = (user: string, product: string) =>
    as("authenticated", user, (tx) => tx.query("insert into public.wishlist_items (user_id, product_id) values ($1, $2)", [user, product]));

  it("lets a customer save a published product and see only their own list", async () => {
    await save(SAVER, PRODUCT);
    await save(OTHER, PRODUCT);
    const own = await as("authenticated", SAVER, (tx) => tx.query<{ user_id: string }>("select user_id from public.wishlist_items"));
    expect(own.rows).toEqual([{ user_id: SAVER }]);
  });

  it("refuses drafts, other people's lists and guests", async () => {
    expect(await failure(save(SAVER, DRAFT))).toMatch(/row-level security/);
    expect(
      await failure(
        as("authenticated", SAVER, (tx) => tx.query("insert into public.wishlist_items (user_id, product_id) values ($1, $2)", [OTHER, PRODUCT])),
      ),
    ).toMatch(/row-level security/);
    const removed = await as("authenticated", SAVER, (tx) => tx.query("delete from public.wishlist_items where user_id = $1", [OTHER]));
    expect(removed.affectedRows ?? 0).toBe(0);
    expect(await failure(as("anon", null, (tx) => tx.query("select * from public.wishlist_items")))).toMatch(/permission denied/);
    expect(await failure(as("anon", null, (tx) => tx.query("select * from public.wishlist_counts()")))).toMatch(/permission denied/);
  });

  it("gives the admin store-wide counts, and lets a customer remove their own", async () => {
    const counts = await as("authenticated", ADMIN, (tx) =>
      tx.query<{ product_id: string; saves: number }>("select product_id, saves::int as saves from public.wishlist_counts()"),
    );
    expect(counts.rows).toEqual([{ product_id: PRODUCT, saves: 2 }]);
    await as("authenticated", SAVER, (tx) => tx.query("delete from public.wishlist_items where product_id = $1", [PRODUCT]));
    const left = await db.query<{ n: number }>("select count(*)::int as n from public.wishlist_items");
    expect(left.rows[0].n).toBe(1);
  });
});

describe("discount codes", () => {
  async function createCode(fields: string, values: unknown[]): Promise<string> {
    const result = await as("authenticated", ADMIN, (tx) =>
      tx.query<{ id: string }>(`insert into public.discount_codes ${fields} returning id`, values),
    );
    return result.rows[0].id;
  }

  async function orderWith(codeId: string, customer: Record<string, string>, subtotal = 60, status = "received") {
    return as("service_role", null, (tx) =>
      tx.query<{ id: string; discount_code: string }>(
        `insert into public.orders (channel, status, payment_method, currency, items, subtotal, total, customer, access_token_hash,
                                    discount_code_id, discount_amount)
         values ('web', $1, 'cod', 'USD', '[{}]'::jsonb, $2, $2, $3::jsonb, 'h', $4, 5) returning id, discount_code`,
        [status, subtotal, JSON.stringify(customer), codeId],
      ),
    );
  }

  const uses = async (id: string) =>
    (await db.query<{ uses: number }>("select uses from public.discount_codes where id = $1", [id])).rows[0].uses;

  it("is invisible to shoppers and signed-in non-admins", async () => {
    await createCode("(code, kind, value) values ('SECRET10', 'percent', 10)", []);
    expect(await failure(as("anon", null, (tx) => tx.query("select * from public.discount_codes")))).toMatch(/permission denied/);
    const stranger = await as("authenticated", SHOPPER, (tx) => tx.query("select * from public.discount_codes"));
    expect(stranger.rows).toHaveLength(0);
    expect(
      await failure(as("authenticated", SHOPPER, (tx) => tx.query("insert into public.discount_codes (code, kind, value) values ('MINE', 'percent', 100)"))),
    ).toMatch(/row-level security/);
    expect(await failure(as("anon", null, (tx) => tx.query("select * from public.discount_redemptions")))).toMatch(/permission denied/);
  });

  it("refuses badly formed codes", async () => {
    expect(await failure(createCode("(code, kind, value) values ('lower', 'percent', 10)", []))).toMatch(/check/);
    expect(await failure(createCode("(code, kind, value) values ('TOOMUCH', 'percent', 150)", []))).toMatch(/check/);
    expect(await failure(createCode("(code, kind, value) values ('ZERO', 'amount', 0)", []))).toMatch(/check/);
  });

  it("counts uses, stops at the limit, and gives a use back on cancel", async () => {
    const id = await createCode("(code, kind, value, max_uses) values ('TWICE', 'amount', 5, 2)", []);
    const first = await orderWith(id, { name: "A", email: "a@x.example" });
    expect(first.rows[0].discount_code).toBe("TWICE");
    await orderWith(id, { name: "B", email: "b@x.example" });
    expect(await uses(id)).toBe(2);
    expect(await failure(orderWith(id, { name: "C" }))).toMatch(/used up/);
    await as("authenticated", ADMIN, (tx) =>
      tx.query("select public.admin_transition_order($1, 'received', 'cancelled', 0, '')", [first.rows[0].id]),
    );
    expect(await uses(id)).toBe(1);
    await orderWith(id, { name: "C" });
    expect(await uses(id)).toBe(2);
  });

  it("enforces expiry, minimum order, active and once per customer", async () => {
    const expired = await createCode("(code, kind, value, expires_at) values ('OLD', 'percent', 10, now() - interval '1 day')", []);
    expect(await failure(orderWith(expired, { name: "A" }))).toMatch(/expired/);
    const minimum = await createCode("(code, kind, value, min_subtotal) values ('BIG50', 'amount', 5, 50)", []);
    expect(await failure(orderWith(minimum, { name: "A" }, 40))).toMatch(/minimum/);
    const off = await createCode("(code, kind, value, active) values ('PAUSED', 'free_shipping', 0, false)", []);
    expect(await failure(orderWith(off, { name: "A" }))).toMatch(/not valid/);
    const once = await createCode("(code, kind, value, once_per_customer) values ('ONCE', 'percent', 20, true)", []);
    await orderWith(once, { name: "A", email: "Same@X.example", phone: "+44 7700 900123" });
    expect(await failure(orderWith(once, { name: "A", email: "same@x.example" }))).toMatch(/already used/);
    expect(await failure(orderWith(once, { name: "A", phone: "44-7700-900123" }))).toMatch(/already used/);
    await orderWith(once, { name: "D", email: "d@x.example" });
    expect(await uses(once)).toBe(2);
  });

  it("returns the use when an unsent handoff is deleted", async () => {
    const id = await createCode("(code, kind, value) values ('HANDOFF', 'percent', 10)", []);
    const order = await orderWith(id, { name: "A" }, 60, "prepared");
    expect(await uses(id)).toBe(1);
    await as("authenticated", ADMIN, (tx) => tx.query("delete from public.orders where id = $1", [order.rows[0].id]));
    expect(await uses(id)).toBe(0);
  });
});

describe("delivery time slots", () => {
  const slotOrder = (start: string | null, end: string | null, status = "received") =>
    as("service_role", null, (tx) =>
      tx.query<{ id: string }>(
        `insert into public.orders (channel, status, payment_method, currency, items, subtotal, total, customer, access_token_hash,
                                    delivery_slot_start, delivery_slot_end)
         values ('web', $1, 'cod', 'USD', '[{}]'::jsonb, 10, 10, '{"name":"A"}'::jsonb, 'h', $2, $3) returning id`,
        [status, start, end],
      ),
    );
  const setCapacity = (capacity: number | null) =>
    db.query(`update public.store_settings set data = jsonb_set(data, '{slots}', $1::jsonb) where id = 1`, [
      JSON.stringify({ enabled: true, capacity }),
    ]);

  it("refuses a window that is full, and frees a place on cancel", async () => {
    const start = "2030-01-01T18:00:00Z";
    const end = "2030-01-01T19:00:00Z";
    await setCapacity(2);
    const first = await slotOrder(start, end);
    await slotOrder(start, end);
    expect(await failure(slotOrder(start, end))).toMatch(/time slot full/);
    await slotOrder("2030-01-01T19:00:00Z", "2030-01-01T20:00:00Z");
    await slotOrder(null, null);
    await as("authenticated", ADMIN, (tx) =>
      tx.query("select public.admin_transition_order($1, 'received', 'cancelled', 0, '')", [first.rows[0].id]),
    );
    await slotOrder(start, end);
    await setCapacity(null);
    await slotOrder(start, end);
  });

  it("refuses impossible windows", async () => {
    expect(await failure(slotOrder("2030-01-01T18:00:00Z", null))).toMatch(/check/);
    expect(await failure(slotOrder("2030-01-01T18:00:00Z", "2030-01-01T17:00:00Z"))).toMatch(/check/);
  });
});

describe("refer a friend", () => {
  const REFERRER = "00000000-0000-4000-8000-00000000b0f1";
  const FRIEND = "00000000-0000-4000-8000-00000000b0f2";
  let code = "";

  const referred = (customer: Record<string, string>, customerId: string | null = null, usingCode = code) =>
    as("service_role", null, (tx) =>
      tx.query<{ id: string }>(
        `insert into public.orders (channel, status, payment_method, currency, items, subtotal, total, customer, access_token_hash,
                                    customer_id, discount_code, discount_amount, referrer_id, referral_points)
         values ('web', 'received', 'cod', 'USD', '[{"productId":null,"variantId":null,"quantity":1}]'::jsonb, 50, 45, $1::jsonb, 'h',
                 $2, $3, 5, $4, 200) returning id`,
        [JSON.stringify(customer), customerId, usingCode, REFERRER],
      ),
    );
  const move = (id: string, from: string, to: string) =>
    as("authenticated", ADMIN, (tx) => tx.query("select public.admin_transition_order($1, $2, $3, 0, '')", [id, from, to]));
  const points = async (id: string) =>
    (await db.query<{ points: number }>("select points from public.customers where user_id = $1", [id])).rows[0].points;
  const setReferrals = (on: boolean) =>
    db.query(`update public.store_settings set data = jsonb_set(data, '{rewards}', $1::jsonb) where id = 1`, [
      JSON.stringify({ referralsEnabled: on }),
    ]);

  beforeAll(async () => {
    await db.query("insert into auth.users (id, email) values ($1, 'ref@mail.example'), ($2, 'friend@mail.example')", [REFERRER, FRIEND]);
    await as("service_role", null, (tx) => tx.query("select public.create_customer($1, 'ref@mail.example', 'Rae', 0)", [REFERRER]));
    code = (await db.query<{ referral_code: string }>("select referral_code from public.customers where user_id = $1", [REFERRER]))
      .rows[0].referral_code;
  });

  it("gives every account its own code, readable only by its owner", async () => {
    expect(code).toMatch(/^[A-Z2-9]{7}$/);
    const other = await as("authenticated", SHOPPER, (tx) => tx.query("select referral_code from public.customers where user_id = $1", [REFERRER]));
    expect(other.rows).toHaveLength(0);
  });

  it("refuses referrals when off, wrong codes, own codes and repeat customers", async () => {
    await setReferrals(false);
    expect(await failure(referred({ name: "F", phone: "+44 7700 900111" }))).toMatch(/referral code not valid/);
    await setReferrals(true);
    expect(await failure(referred({ name: "F", phone: "+44 7700 900111" }, null, "WRONG12"))).toMatch(/not valid/);
    expect(await failure(referred({ name: "R", email: "REF@mail.example" }))).toMatch(/own/);
    expect(await failure(referred({ name: "R" }, REFERRER))).toMatch(/own/);

    await as("service_role", null, (tx) =>
      tx.query(
        `insert into public.orders (channel, status, payment_method, currency, items, subtotal, total, customer, access_token_hash)
         values ('web', 'received', 'cod', 'USD', '[{}]'::jsonb, 10, 10, '{"name":"Old","phone":"+44 7700 900222"}'::jsonb, 'h')`,
      ),
    );
    expect(await failure(referred({ name: "Old", phone: "44 7700 900222" }))).toMatch(/first order only/);
  });

  it("credits the friend who shared the code once the order is completed", async () => {
    await setReferrals(true);
    const before = await points(REFERRER);
    const order = await referred({ name: "F", email: "friend@mail.example" }, null);
    const id = order.rows[0].id;
    expect(await failure(referred({ name: "F again", email: "Friend@mail.example" }))).toMatch(/first order only/);
    await move(id, "received", "confirmed");
    await move(id, "confirmed", "fulfilled");
    expect(await points(REFERRER)).toBe(before);
    await move(id, "fulfilled", "completed");
    expect(await points(REFERRER)).toBe(before + 200);
    const history = await db.query("select kind, points from public.reward_events where order_id = $1", [id]);
    expect(history.rows).toEqual([{ kind: "referral", points: 200 }]);
  });

  it("lets a cancelled first order count as no order", async () => {
    const first = await referred({ name: "G", phone: "+44 7700 900333" });
    await move(first.rows[0].id, "received", "cancelled");
    await referred({ name: "G", phone: "+44 7700 900333" });
  });
});

describe("product reviews", () => {
  const BUYER = "00000000-0000-4000-8000-00000000b0a1";

  const submit = (user: string, rating: number, body = "Great") =>
    as("authenticated", user, (tx) =>
      tx.query<{ status: string; author: string }>("select status, author from public.submit_review($1, $2, $3)", [PRODUCT, rating, body]),
    );

  beforeAll(async () => {
    await db.query("insert into auth.users (id, email) values ($1, 'buyer@mail.example')", [BUYER]);
    await as("service_role", null, (tx) => tx.query("select public.create_customer($1, 'buyer@mail.example', 'Bea Lund Ortiz', 0)", [BUYER]));
  });

  it("lets only customers with a completed order for the product review it", async () => {
    expect(await failure(as("anon", null, (tx) => tx.query("select public.submit_review($1, 5, 'x')", [PRODUCT])))).toMatch(/permission denied/);
    expect(await failure(submit(BUYER, 5))).toMatch(/only customers who bought/);

    const order = await as("service_role", null, (tx) =>
      tx.query<{ id: string }>(
        `insert into public.orders (channel, status, payment_method, currency, items, subtotal, total, customer, access_token_hash, customer_id)
         values ('web', 'received', 'cod', 'USD', $1::jsonb, 20, 20, '{"name":"Bea"}'::jsonb, 'h', $2) returning id`,
        [JSON.stringify([{ productId: PRODUCT, variantId: null, quantity: 1 }]), BUYER],
      ),
    );
    expect(await failure(submit(BUYER, 5))).toMatch(/only customers who bought/);
    await db.query("update public.orders set status = 'completed' where id = $1", [order.rows[0].id]);

    expect(await failure(submit(BUYER, 6))).toMatch(/rating/);
    const review = await submit(BUYER, 4);
    expect(review.rows[0]).toEqual({ status: "pending", author: "Bea O." });
  });

  it("keeps reviews private until approved, and re-checks an edited one", async () => {
    expect(await failure(as("anon", null, (tx) => tx.query("select * from public.product_reviews")))).toMatch(/permission denied/);
    const stranger = await as("authenticated", SHOPPER, (tx) => tx.query("select * from public.product_reviews"));
    expect(stranger.rows).toHaveLength(0);
    expect(
      (await as("authenticated", SHOPPER, (tx) => tx.query("update public.product_reviews set status = 'approved' returning id"))).rows,
    ).toHaveLength(0);
    const own = await as("authenticated", BUYER, (tx) => tx.query("update public.product_reviews set status = 'approved' returning id"));
    expect(own.rows).toHaveLength(0);

    await as("authenticated", ADMIN, (tx) => tx.query("update public.product_reviews set status = 'approved'"));
    const edited = await submit(BUYER, 2, "Changed my mind");
    expect(edited.rows[0].status).toBe("pending");
    const count = await db.query("select count(*)::int as n from public.product_reviews where customer_id = $1", [BUYER]);
    expect(count.rows[0]).toEqual({ n: 1 });
  });
});

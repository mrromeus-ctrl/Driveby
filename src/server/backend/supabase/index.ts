import "server-only";
import { REVIEW_STATUSES, type Review, type ReviewStatus } from "@/lib/domain/reviews";
import { randomUUID } from "node:crypto";
import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { ORDER_STATUSES } from "@/lib/domain/orders";
import type { Customer, RewardEvent } from "@/lib/domain/rewards";
import { parseSettings } from "@/lib/domain/settings";
import { MAX_SAVED, parseSavedIds } from "@/lib/domain/wishlist";
import { CODE_PATTERN, type DiscountCode } from "@/lib/domain/discounts";
import type { Grouping, OrderStatus, Product } from "@/lib/domain/types";
import { supabaseConfig, type SupabaseConfig } from "@/server/env";
import {
  ConflictError,
  NotFoundError,
  type AdminApi,
  type AdminUser,
  type AuthApi,
  type Backend,
  type CustomerApi,
  type CustomerOrder,
  type GroupingKind,
  type PublicApi,
} from "../types";
import { anonClient, isolatedClient, serviceClient, sessionClient } from "./clients";
import {
  fromGrouping,
  fromNewOrder,
  fromProduct,
  GROUPING_COLUMNS,
  ORDER_COLUMNS,
  PRODUCT_COLUMNS,
  toGrouping,
  toOrder,
  toProduct,
} from "./mappers";

export const MEDIA_BUCKET = "store-media";

/* ------------------------------------------------------------- errors */

function fail(error: PostgrestError | { message: string; code?: string } | null, context: string): never {
  const code = error && "code" in error ? error.code : undefined;
  const message = error?.message ?? "Unknown error";
  if (code === "23505") {
    throw new ConflictError(
      message.includes("slug")
        ? "That URL handle is already used by another item."
        : "That value is already in use.",
    );
  }
  if (code === "P0002") throw new NotFoundError(message);
  if (/conflict/i.test(message)) {
    throw new ConflictError("Someone else updated this order a moment ago. Reload to continue.");
  }
  if (code === "P0001") throw new ConflictError(message);
  if (code === "42501" || /row-level security|permission denied/i.test(message)) {
    throw new Error("Your account is not allowed to do that.");
  }
  throw new Error(`${context}: ${message}`);
}

async function fetchAllRows(
  query: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: PostgrestError | null }>,
): Promise<Record<string, unknown>[]> {
  const page = 1000; // PostgREST's default max rows per request
  const rows: Record<string, unknown>[] = [];
  for (let from = 0; ; from += page) {
    const { data, error } = await query(from, from + page - 1);
    if (error) fail(error, "Loading data");
    rows.push(...((data ?? []) as Record<string, unknown>[]));
    if (!data || data.length < page) return rows;
  }
}

function table(kind: GroupingKind) {
  return kind === "category" ? "categories" : "collections";
}

/* ------------------------------------------------------------- public */

function publicApi(config: SupabaseConfig): PublicApi {
  return {
    async loadSettings() {
      const { data, error } = await anonClient(config)
        .from("store_settings")
        .select("data")
        .eq("id", 1)
        .maybeSingle();
      if (error) fail(error, "Loading settings");
      return parseSettings(data?.data);
    },

    async loadCatalog() {
      const client = anonClient(config);
      const [products, categories, collections] = await Promise.all([
        fetchAllRows((from, to) =>
          client.from("products").select(PRODUCT_COLUMNS).neq("status", "draft").order("created_at").range(from, to),
        ),
        fetchAllRows((from, to) => client.from("categories").select(GROUPING_COLUMNS).order("sort_order").range(from, to)),
        fetchAllRows((from, to) => client.from("collections").select(GROUPING_COLUMNS).order("sort_order").range(from, to)),
      ]);
      return {
        products: products.map(toProduct),
        categories: categories.map(toGrouping),
        collections: collections.map(toGrouping),
      };
    },

    async createOrder(order, accessTokenHash) {
      const { data, error } = await serviceClient(config)
        .from("orders")
        .insert(fromNewOrder(order, accessTokenHash))
        .select("id, number")
        .single();
      if (error) fail(error, "Saving the order");
      return { id: data.id as string, number: Number(data.number) };
    },

    async findCustomerOrder(id, accessTokenHash) {
      const { data, error } = await serviceClient(config)
        .from("orders")
        .select(ORDER_COLUMNS)
        .eq("id", id)
        .eq("access_token_hash", accessTokenHash)
        .maybeSingle();
      if (error) fail(error, "Loading the order");
      return data ? toOrder(data) : null;
    },

    async markWhatsAppOpened(id, accessTokenHash) {
      const { data, error } = await serviceClient(config).rpc("mark_whatsapp_opened", {
        p_order_id: id,
        p_token_hash: accessTokenHash,
      });
      if (error) fail(error, "Updating the order");
      return Boolean(data);
    },

    reviews: {
      async forProduct(productId, limit) {
        const service = serviceClient(config);
        const [all, latest] = await Promise.all([
          service.from("product_reviews").select("rating").eq("product_id", productId).eq("status", "approved").limit(10000),
          service
            .from("product_reviews")
            .select(REVIEW_COLUMNS)
            .eq("product_id", productId)
            .eq("status", "approved")
            .order("created_at", { ascending: false })
            .limit(limit),
        ]);
        if (all.error) fail(all.error, "Loading reviews");
        if (latest.error) fail(latest.error, "Loading reviews");
        return {
          ratings: (all.data ?? []).map((row) => Number(row.rating)),
          reviews: (latest.data ?? []).map(toReview),
        };
      },
    },
    async slotBookings(from) {
      const { data, error } = await serviceClient(config)
        .from("orders")
        .select("delivery_slot_start")
        .gte("delivery_slot_start", from)
        .not("status", "in", "(cancelled,discarded)")
        .limit(5000);
      if (error) fail(error, "Checking delivery times");
      const booked: Record<string, number> = {};
      for (const row of data ?? []) {
        const start = new Date(String(row.delivery_slot_start)).toISOString();
        booked[start] = (booked[start] ?? 0) + 1;
      }
      return booked;
    },
    discounts: {
      async find(code) {
        if (!CODE_PATTERN.test(code)) return null;
        const { data, error } = await serviceClient(config).from("discount_codes").select(DISCOUNT_COLUMNS).eq("code", code).maybeSingle();
        if (error) fail(error, "Checking the discount code");
        return data ? toDiscount(data) : null;
      },
      async usedBy(codeId, keys) {
        if (keys.length === 0) return false;
        const { count, error } = await serviceClient(config)
          .from("discount_redemptions")
          .select("order_id", { count: "exact", head: true })
          .eq("code_id", codeId)
          .overlaps("customer_keys", keys);
        if (error) fail(error, "Checking the discount code");
        return (count ?? 0) > 0;
      },
      async findReferral(code) {
        if (!/^[A-Z0-9]{6,12}$/.test(code)) return null;
        const { data, error } = await serviceClient(config)
          .from("customers")
          .select("user_id, email")
          .eq("referral_code", code)
          .maybeSingle();
        if (error) fail(error, "Checking the referral code");
        return data ? { customerId: String(data.user_id), email: String(data.email ?? "") } : null;
      },
      async hasOrdered(keys) {
        if (keys.length === 0) return false;
        const { count, error } = await serviceClient(config)
          .from("orders")
          .select("id", { count: "exact", head: true })
          .overlaps("customer_keys", keys)
          .not("status", "in", "(cancelled,discarded)");
        if (error) fail(error, "Checking earlier orders");
        return (count ?? 0) > 0;
      },
      async anyActive() {
        const { count, error } = await serviceClient(config)
          .from("discount_codes")
          .select("id", { count: "exact", head: true })
          .eq("active", true)
          .or(`expires_at.is.null,expires_at.gt."${new Date().toISOString()}"`);
        if (error) {
          console.error("[checkout] could not check for discount codes:", error.message);
          return false;
        }
        return (count ?? 0) > 0;
      },
    },
  };
}

const DISCOUNT_COLUMNS = "id, code, kind, value, min_subtotal, expires_at, max_uses, once_per_customer, uses, active, created_at";

function toDiscount(row: Record<string, unknown>): DiscountCode {
  return {
    id: String(row.id),
    code: String(row.code),
    kind: row.kind as DiscountCode["kind"],
    value: Number(row.value ?? 0),
    minSubtotal: row.min_subtotal === null || row.min_subtotal === undefined ? null : Number(row.min_subtotal),
    expiresAt: typeof row.expires_at === "string" ? row.expires_at : null,
    maxUses: row.max_uses === null || row.max_uses === undefined ? null : Number(row.max_uses),
    oncePerCustomer: Boolean(row.once_per_customer),
    uses: Number(row.uses ?? 0),
    active: Boolean(row.active),
    createdAt: String(row.created_at),
  };
}

/* -------------------------------------------------------------- admin */

function storagePathOf(config: SupabaseConfig, url: string): string | null {
  const prefix = `${config.url}/storage/v1/object/public/${MEDIA_BUCKET}/`;
  return url.startsWith(prefix) ? decodeURIComponent(url.slice(prefix.length)) : null;
}

function adminApi(config: SupabaseConfig, client: SupabaseClient, user: AdminUser): AdminApi {
  return {
    user,

    async loadSettings() {
      const { data, error } = await client.from("store_settings").select("data").eq("id", 1).maybeSingle();
      if (error) fail(error, "Loading settings");
      return parseSettings(data?.data);
    },

    async saveSettings(settings) {
      const { error, count } = await client
        .from("store_settings")
        .update({ data: settings }, { count: "exact" })
        .eq("id", 1);
      if (error) fail(error, "Saving settings");
      if (count === 0) throw new Error("Your account is not allowed to change settings.");
    },

    async loadCatalog() {
      const [products, categories, collections] = await Promise.all([
        fetchAllRows((from, to) => client.from("products").select(PRODUCT_COLUMNS).order("created_at").range(from, to)),
        fetchAllRows((from, to) => client.from("categories").select(GROUPING_COLUMNS).order("sort_order").range(from, to)),
        fetchAllRows((from, to) => client.from("collections").select(GROUPING_COLUMNS).order("sort_order").range(from, to)),
      ]);
      return {
        products: products.map(toProduct),
        categories: categories.map(toGrouping),
        collections: collections.map(toGrouping),
      };
    },

    async writeProduct(product: Product, expectedUpdatedAt) {
      const row = fromProduct(product);
      const { data: existing, error: lookupError } = await client
        .from("products")
        .select("id, updated_at")
        .eq("id", product.id)
        .maybeSingle();
      if (lookupError) fail(lookupError, "Saving the product");

      if (!existing) {
        const { data, error } = await client.from("products").insert(row).select(PRODUCT_COLUMNS).single();
        if (error) fail(error, "Saving the product");
        return toProduct(data);
      }

      let query = client.from("products").update(row).eq("id", product.id);
      if (expectedUpdatedAt) query = query.eq("updated_at", expectedUpdatedAt);
      const { data, error } = await query.select(PRODUCT_COLUMNS);
      if (error) fail(error, "Saving the product");
      if (!data || data.length === 0) {
        throw new ConflictError(
          "This product changed since you opened it (another tab, or an order took stock). Reload to see the latest version.",
        );
      }
      return toProduct(data[0]);
    },

    async deleteProduct(id) {
      const { error } = await client.from("products").delete().eq("id", id);
      if (error) fail(error, "Deleting the product");
    },

    async writeGrouping(kind, input) {
      if (input.id) {
        const { data, error } = await client
          .from(table(kind))
          .update({
            name: input.name,
            slug: input.slug,
            description: input.description,
            image_url: input.imageUrl || null,
            visible: input.visible,
          })
          .eq("id", input.id)
          .select(GROUPING_COLUMNS);
        if (error) fail(error, `Saving the ${kind}`);
        if (!data?.length) throw new NotFoundError();
        return toGrouping(data[0]);
      }
      const { data: last } = await client
        .from(table(kind))
        .select("sort_order")
        .order("sort_order", { ascending: false })
        .limit(1)
        .maybeSingle();
      const stamp = new Date().toISOString();
      const grouping: Grouping = {
        id: randomUUID(),
        name: input.name,
        slug: input.slug,
        description: input.description,
        imageUrl: input.imageUrl || null,
        visible: input.visible,
        sortOrder: (last ? Number(last.sort_order) : -1) + 1,
        isDemo: false,
        createdAt: stamp,
        updatedAt: stamp,
      };
      const { data, error } = await client.from(table(kind)).insert(fromGrouping(grouping)).select(GROUPING_COLUMNS).single();
      if (error) fail(error, `Saving the ${kind}`);
      return toGrouping(data);
    },

    async deleteGrouping(kind, id) {
      const { error } = await client.from(table(kind)).delete().eq("id", id);
      if (error) fail(error, `Deleting the ${kind}`);
    },

    async reorderGroupings(kind, orderedIds) {
      const { error } = await client.rpc("admin_reorder", { p_kind: kind, p_ids: orderedIds });
      if (error) fail(error, "Saving the order");
    },

    async setCollectionProducts(collectionId, productIds) {
      const { error } = await client.rpc("admin_set_collection_products", {
        p_collection_id: collectionId,
        p_product_ids: productIds,
      });
      if (error) fail(error, "Saving the collection");
    },

    async listOrders({ statuses, search, limit, offset }) {
      let query = client
        .from("orders")
        .select(ORDER_COLUMNS, { count: "exact" })
        .order("created_at", { ascending: false })
        .range(offset, offset + limit - 1);
      if (statuses) query = query.in("status", statuses);
      const term = search?.trim().replace(/^#/, "") ?? "";
      if (term) {
        if (/^\d+$/.test(term) && term.length <= 9) {
          query = query.or(`number.eq.${term},customer->>phone.ilike.*${term}*`);
        } else {
          const safe = term.replace(/[%*,()"\\]/g, " ").trim();
          query = query.or(
            `customer->>name.ilike.*${safe}*,customer->>email.ilike.*${safe}*,customer->>phone.ilike.*${safe}*`,
          );
        }
      }
      const { data, error, count } = await query;
      if (error) fail(error, "Loading orders");
      return { orders: (data ?? []).map(toOrder), total: count ?? 0 };
    },

    async ordersSince(isoDate) {
      const rows = await fetchAllRows((from, to) =>
        client.from("orders").select(ORDER_COLUMNS).gte("created_at", isoDate).order("created_at").range(from, to),
      );
      return rows.map(toOrder);
    },

    async orderStatusCounts() {
      const entries = await Promise.all(
        ORDER_STATUSES.map(async (status) => {
          const { count, error } = await client
            .from("orders")
            .select("id", { count: "exact", head: true })
            .eq("status", status);
          if (error) fail(error, "Counting orders");
          return [status, count ?? 0] as const;
        }),
      );
      return Object.fromEntries(entries) as Record<OrderStatus, number>;
    },

    async getOrder(id) {
      const { data, error } = await client.from("orders").select(ORDER_COLUMNS).eq("id", id).maybeSingle();
      if (error) fail(error, "Loading the order");
      return data ? toOrder(data) : null;
    },

    async transitionOrder({ id, from, to, stockDelta, note }) {
      const { data, error } = await client.rpc("admin_transition_order", {
        p_order_id: id,
        p_from: from,
        p_to: to,
        p_stock_delta: stockDelta,
        p_note: note,
      });
      if (error) fail(error, "Updating the order");
      return toOrder(data as Record<string, unknown>);
    },

    async updateOrder(id, patch) {
      const { data, error } = await client.rpc("admin_update_order", {
        p_order_id: id,
        p_payment_status: patch.paymentStatus ?? null,
        p_internal_note: patch.internalNote ?? null,
      });
      if (error) fail(error, "Updating the order");
      return toOrder(data as Record<string, unknown>);
    },

    async deleteOrder(id) {
      const { error, count } = await client.from("orders").delete({ count: "exact" }).eq("id", id);
      if (error) fail(error, "Deleting the order");
      if (count === 0) throw new ConflictError("Only cancelled orders and unverified handoffs can be deleted.");
    },

    async uploadMedia(file) {
      const objectPath = `uploads/${new Date().toISOString().slice(0, 7)}/${randomUUID()}.${file.extension}`;
      const { error } = await client.storage.from(MEDIA_BUCKET).upload(objectPath, file.bytes, {
        contentType: file.contentType,
        cacheControl: "31536000",
        upsert: false,
      });
      if (error) fail({ message: error.message }, "Uploading the photo");
      return { url: client.storage.from(MEDIA_BUCKET).getPublicUrl(objectPath).data.publicUrl };
    },

    async deleteMedia(urls) {
      const paths = urls.map((url) => storagePathOf(config, url)).filter((value): value is string => Boolean(value));
      if (paths.length === 0) return;
      const { error } = await client.storage.from(MEDIA_BUCKET).remove(paths);
      if (error) fail({ message: error.message }, "Deleting photos");
    },

    async importCatalog(catalog) {
      // Imported items keep their age, so "New" badges and "newest first"
      // look the same as in the local demo store.
      for (const [name, rows] of [
        ["categories", catalog.categories.map((item) => ({ ...fromGrouping(item), created_at: item.createdAt }))],
        ["collections", catalog.collections.map((item) => ({ ...fromGrouping(item), created_at: item.createdAt }))],
        ["products", catalog.products.map((item) => ({ ...fromProduct(item), created_at: item.createdAt }))],
      ] as const) {
        if (rows.length === 0) continue;
        const { error } = await client.from(name).upsert(rows, { onConflict: "id" });
        if (error) fail(error, `Importing ${name}`);
      }
    },

    async removeDemoContent() {
      const removed = { products: 0, categories: 0, collections: 0 };
      for (const name of ["products", "collections", "categories"] as const) {
        const { error, count } = await client.from(name).delete({ count: "exact" }).eq("is_demo", true);
        if (error) fail(error, `Removing demo ${name}`);
        removed[name] = count ?? 0;
      }
      return removed;
    },

    async changePassword(currentPassword, newPassword) {
      // Check the current password on a throwaway client, then end only that
      // check's session ("local": the owner's other devices stay signed in).
      const verifier = isolatedClient(config);
      const check = await verifier.auth.signInWithPassword({
        email: user.email,
        password: currentPassword,
      });
      if (check.error) throw new ConflictError("Your current password is not correct.");
      await verifier.auth.signOut({ scope: "local" }).catch(() => undefined);
      const { error } = await client.auth.updateUser({ password: newPassword });
      if (error) throw new Error(error.message);
    },

    async listCustomers({ search, limit, offset }) {
      let query = client
        .from("customers")
        .select("user_id, email, name, points, created_at", { count: "exact" })
        .order("created_at", { ascending: false })
        .range(offset, offset + limit - 1);
      const term = search?.trim().replace(/[%*,()"\\]/g, " ").trim() ?? "";
      if (term) query = query.or(`email.ilike.*${term}*,name.ilike.*${term}*`);
      const { data, error, count } = await query;
      if (error) fail(error, "Loading customers");
      return {
        customers: (data ?? []).map((row) => ({ ...toCustomer(row), createdAt: String(row.created_at) })),
        total: count ?? 0,
      };
    },

    async listReviews({ status, limit, offset }) {
      const [page, ...counts] = await Promise.all([
        client
          .from("product_reviews")
          .select(`${REVIEW_COLUMNS}, products(name, slug), customers(email)`, { count: "exact" })
          .eq("status", status)
          .order("created_at", { ascending: false })
          .range(offset, offset + limit - 1),
        ...REVIEW_STATUSES.map((candidate) =>
          client.from("product_reviews").select("id", { count: "exact", head: true }).eq("status", candidate),
        ),
      ]);
      if (page.error) fail(page.error, "Loading reviews");
      // A joined row comes back as an object (or a one-item list).
      const relation = (value: unknown): Record<string, unknown> => {
        const row = Array.isArray(value) ? value[0] : value;
        return row && typeof row === "object" ? (row as Record<string, unknown>) : {};
      };
      return {
        reviews: (page.data ?? []).map((row) => {
          const product = relation(row.products);
          const customer = relation(row.customers);
          return {
            ...toReview(row),
            productName: typeof product.name === "string" ? product.name : "",
            productSlug: typeof product.slug === "string" ? product.slug : "",
            customerEmail: typeof customer.email === "string" ? customer.email : "",
          };
        }),
        total: page.count ?? 0,
        counts: Object.fromEntries(REVIEW_STATUSES.map((candidate, index) => [candidate, counts[index].count ?? 0])) as Record<
          ReviewStatus,
          number
        >,
      };
    },

    async setReviewStatus(id, status) {
      const { data, error } = await client.from("product_reviews").update({ status }).eq("id", id).select("id");
      if (error) fail(error, "Updating the review");
      if (!data?.length) throw new NotFoundError("That review no longer exists.");
    },

    async deleteReview(id) {
      const { error } = await client.from("product_reviews").delete().eq("id", id);
      if (error) fail(error, "Deleting the review");
    },

    async listDiscounts() {
      const { data, error } = await client.from("discount_codes").select(DISCOUNT_COLUMNS).order("created_at", { ascending: false });
      if (error) fail(error, "Loading discount codes");
      return (data ?? []).map(toDiscount);
    },

    async saveDiscount(id, input) {
      const row = {
        code: input.code,
        kind: input.kind,
        value: input.value,
        min_subtotal: input.minSubtotal,
        expires_at: input.expiresAt,
        max_uses: input.maxUses,
        once_per_customer: input.oncePerCustomer,
        active: input.active,
      };
      const query = id
        ? client.from("discount_codes").update(row).eq("id", id).select(DISCOUNT_COLUMNS).single()
        : client.from("discount_codes").insert(row).select(DISCOUNT_COLUMNS).single();
      const { data, error } = await query;
      if (error) fail(error, "Saving the discount code");
      return toDiscount(data);
    },

    async deleteDiscount(id) {
      const { error } = await client.from("discount_codes").delete().eq("id", id);
      if (error) fail(error, "Deleting the discount code");
    },

    async wishlistCounts() {
      const { data, error } = await client.rpc("wishlist_counts");
      if (error) fail(error, "Loading saved counts");
      const counts: Record<string, number> = {};
      for (const row of (data ?? []) as { product_id: string; saves: number | string }[]) {
        counts[String(row.product_id)] = Number(row.saves);
      }
      return counts;
    },
  };
}

/* ------------------------------------------------------------ reviews */

const REVIEW_COLUMNS = "id, product_id, rating, body, author, status, created_at";

function toReview(row: Record<string, unknown>): Review {
  const status = String(row.status);
  return {
    id: String(row.id),
    productId: String(row.product_id),
    rating: Number(row.rating),
    body: typeof row.body === "string" ? row.body : "",
    author: typeof row.author === "string" ? row.author : "",
    status: (REVIEW_STATUSES as readonly string[]).includes(status) ? (status as ReviewStatus) : "pending",
    createdAt: String(row.created_at),
  };
}

/* ---------------------------------------------------------- customers */

function toCustomer(row: Record<string, unknown>): Customer {
  return {
    id: String(row.user_id),
    email: typeof row.email === "string" ? row.email : "",
    name: typeof row.name === "string" ? row.name : "",
    points: Number(row.points ?? 0),
    referralCode: typeof row.referral_code === "string" ? row.referral_code : "",
  };
}

const CUSTOMER_COLUMNS = "user_id, email, name, points, referral_code";

function customerApi(config: SupabaseConfig): CustomerApi {
  return {
    async current() {
      const client = await sessionClient(config);
      const { data, error } = await client.auth.getUser();
      if (error || !data.user) return null;
      const user = data.user;
      const read = () => client.from("customers").select(CUSTOMER_COLUMNS).eq("user_id", user.id).maybeSingle();
      let { data: row } = await read();
      if (!row) {
        // Someone who signed in without signing up here (the owner, say):
        // they get an account, without the sign-up bonus.
        const name = typeof user.user_metadata?.name === "string" ? user.user_metadata.name : "";
        const created = await serviceClient(config).rpc("create_customer", {
          p_user_id: user.id,
          p_email: user.email ?? "",
          p_name: name,
          p_bonus: 0,
        });
        if (created.error) fail(created.error, "Creating the account");
        ({ data: row } = await read());
      }
      return row ? toCustomer(row) : null;
    },

    async signUp({ email, password, name, bonus }) {
      const client = await sessionClient(config);
      const { data, error } = await client.auth.signUp({
        email: email.trim(),
        password,
        options: { data: { name } },
      });
      if (error) {
        const code = "code" in error ? String(error.code ?? "") : "";
        if (code === "user_already_exists" || code === "email_exists" || /already registered/i.test(error.message)) {
          return { ok: false, reason: "exists" };
        }
        if (code === "weak_password") return { ok: false, reason: "weak-password" };
        if (code === "signup_disabled" || /signups? not allowed/i.test(error.message)) return { ok: false, reason: "closed" };
        return { ok: false, reason: "unavailable" };
      }
      // With email confirmation on, an address already in use comes back as
      // a user with no identities instead of an error.
      if (!data.user || data.user.identities?.length === 0) return { ok: false, reason: "exists" };
      const created = await serviceClient(config).rpc("create_customer", {
        p_user_id: data.user.id,
        p_email: data.user.email ?? email,
        p_name: name,
        p_bonus: bonus,
      });
      if (created.error) console.error("[accounts] the new account row could not be created:", created.error.message);
      return { ok: true, needsConfirmation: !data.session };
    },

    async signIn(email, password) {
      const client = await sessionClient(config);
      const { error } = await client.auth.signInWithPassword({ email: email.trim(), password });
      if (!error) return { ok: true };
      const code = "code" in error ? String(error.code ?? "") : "";
      if (code === "email_not_confirmed") return { ok: false, reason: "unconfirmed" };
      return { ok: false, reason: error.status && error.status >= 500 ? "unavailable" : "invalid" };
    },

    async signOut() {
      await (await sessionClient(config)).auth.signOut();
    },

    async history(customerId, limit) {
      const client = await sessionClient(config);
      const { data, error } = await client
        .from("reward_events")
        .select("id, kind, points, order_number, created_at")
        .eq("user_id", customerId)
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) fail(error, "Loading your points");
      return (data ?? []).map(
        (row): RewardEvent => ({
          id: String(row.id),
          kind: row.kind as RewardEvent["kind"],
          points: Number(row.points),
          orderNumber: row.order_number === null ? null : Number(row.order_number),
          createdAt: String(row.created_at),
        }),
      );
    },

    async orders(customerId, limit) {
      // Orders hold the owner's private note, so shoppers never query them
      // directly: the server reads them, for the verified account only.
      const { data, error } = await serviceClient(config)
        .from("orders")
        .select(ORDER_COLUMNS)
        .eq("customer_id", customerId)
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) fail(error, "Loading your orders");
      return (data ?? []).map((row): CustomerOrder => {
        const order = toOrder(row);
        return {
          id: order.id,
          number: order.number,
          status: order.status,
          currency: order.currency,
          total: order.total,
          createdAt: order.createdAt,
          rewards: order.rewards,
          itemCount: order.items.reduce((sum, item) => sum + item.quantity, 0),
        };
      });
    },

    async passwordResetToken(email) {
      const service = serviceClient(config);
      // Generates the link's token without Supabase sending an email of its own.
      const { data, error } = await service.auth.admin.generateLink({ type: "recovery", email: email.trim() });
      if (error || !data.user || !data.properties?.hashed_token) {
        if (error && error.status !== 404 && !/not.*found/i.test(error.message)) {
          console.error("[accounts] could not create a reset link:", error.message);
        }
        return null;
      }
      const user = data.user;
      const { data: admin } = await service.from("admin_users").select("user_id").eq("user_id", user.id).maybeSingle();
      if (admin) return null;
      const { data: customer } = await service.from("customers").select("name").eq("user_id", user.id).maybeSingle();
      const name =
        (typeof customer?.name === "string" && customer.name) ||
        (typeof user.user_metadata?.name === "string" ? user.user_metadata.name : "");
      return { tokenHash: data.properties.hashed_token, email: user.email ?? email, name };
    },

    async resetPassword(tokenHash, password) {
      const client = await sessionClient(config);
      const { data, error } = await client.auth.verifyOtp({ type: "recovery", token_hash: tokenHash });
      if (error || !data.user) return { ok: false, reason: "expired" };
      const { data: isAdmin } = await client.rpc("is_admin");
      if (isAdmin === true) {
        await client.auth.signOut();
        return { ok: false, reason: "expired" };
      }
      const updated = await client.auth.updateUser({ password });
      if (!updated.error) return { ok: true };
      const code = "code" in updated.error ? String(updated.error.code ?? "") : "";
      // Choosing the password they already had still leaves them signed in with it.
      if (code === "same_password") return { ok: true };
      await client.auth.signOut();
      if (code === "weak_password") return { ok: false, reason: "weak_password" };
      console.error("[accounts] the new password could not be saved:", updated.error.message);
      return { ok: false, reason: "unavailable" };
    },

    async myReview(customerId, productId) {
      const client = await sessionClient(config);
      const [eligible, own] = await Promise.all([
        client.rpc("can_review", { p_product_id: productId }),
        client.from("product_reviews").select(REVIEW_COLUMNS).eq("customer_id", customerId).eq("product_id", productId).maybeSingle(),
      ]);
      if (eligible.error) fail(eligible.error, "Checking your orders");
      if (own.error) fail(own.error, "Loading your review");
      return { eligible: eligible.data === true, review: own.data ? toReview(own.data) : null };
    },

    async submitReview(productId, rating, body) {
      const client = await sessionClient(config);
      const { data, error } = await client
        .rpc("submit_review", { p_product_id: productId, p_rating: rating, p_body: body })
        .single();
      if (error) fail(error, "Saving your review");
      return toReview(data as Record<string, unknown>);
    },

    async savedProducts(customerId) {
      const client = await sessionClient(config);
      const { data, error } = await client
        .from("wishlist_items")
        .select("product_id")
        .eq("user_id", customerId)
        .order("created_at", { ascending: false })
        .limit(MAX_SAVED);
      if (error) fail(error, "Loading saved products");
      return (data ?? []).map((row) => String(row.product_id));
    },

    async saveProducts(customerId, productIds) {
      const ids = parseSavedIds(productIds);
      if (ids.length === 0) return;
      const client = await sessionClient(config);
      // Only published products can be saved; anything else would fail the whole batch.
      const { data: live, error: readError } = await client.from("products").select("id").in("id", ids).eq("status", "active");
      if (readError) fail(readError, "Saving products");
      const rows = (live ?? []).map((row) => ({ user_id: customerId, product_id: String(row.id) }));
      if (rows.length === 0) return;
      const { error } = await client
        .from("wishlist_items")
        .upsert(rows, { onConflict: "user_id,product_id", ignoreDuplicates: true });
      if (error) fail(error, "Saving products");
    },

    async unsaveProduct(customerId, rawId) {
      const [productId] = parseSavedIds([rawId]);
      if (!productId) return;
      const client = await sessionClient(config);
      const { error } = await client.from("wishlist_items").delete().eq("user_id", customerId).eq("product_id", productId);
      if (error) fail(error, "Removing a saved product");
    },
  };
}


/* --------------------------------------------------------------- auth */

function authApi(config: SupabaseConfig): AuthApi {
  async function adminFrom(client: SupabaseClient): Promise<AdminUser | null> {
    const { data, error } = await client.auth.getUser();
    if (error || !data.user) return null;
    const { data: isAdmin, error: roleError } = await client.rpc("is_admin");
    if (roleError || isAdmin !== true) return null;
    return { id: data.user.id, email: data.user.email ?? "" };
  }

  return {
    async currentAdmin() {
      return adminFrom(await sessionClient(config));
    },

    async signIn(email, password) {
      const client = await sessionClient(config);
      const { error } = await client.auth.signInWithPassword({ email: email.trim(), password });
      if (error) {
        return { ok: false, reason: error.status && error.status >= 500 ? "unavailable" : "invalid" };
      }
      const { data: isAdmin } = await client.rpc("is_admin");
      if (isAdmin !== true) {
        await client.auth.signOut();
        return { ok: false, reason: "not-admin" };
      }
      return { ok: true };
    },

    async signOut() {
      await (await sessionClient(config)).auth.signOut();
    },

    async setupState() {
      const { error } = await anonClient(config).from("store_settings").select("id").limit(1);
      if (error) {
        return {
          kind: "misconfigured",
          reason: /does not exist|schema cache/i.test(error.message)
            ? "The database tables are missing. Run `npm run db:migrate`, or paste the files in supabase/migrations into the Supabase SQL editor."
            : `Supabase could not be reached: ${error.message}`,
        };
      }
      if (!config.secretKey) {
        return {
          kind: "misconfigured",
          reason: "SUPABASE_SECRET_KEY is not set. The store needs it on the server to save orders.",
        };
      }
      return { kind: "ready" };
    },

    async createOwner() {
      throw new Error("With Supabase, create the admin with `npm run admin:create` or the SQL in the README.");
    },
  };
}

export function createSupabaseBackend(): Backend {
  const config = supabaseConfig();
  if (!config) {
    throw new Error("SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY must both be set to use Supabase.");
  }
  return {
    kind: "supabase",
    public: publicApi(config),
    auth: authApi(config),
    customers: customerApi(config),
    async admin(user) {
      return adminApi(config, await sessionClient(config), user);
    },
  };
}

"use server";

import { parseSavedIds } from "@/lib/domain/wishlist";
import type { Product } from "@/lib/domain/types";
import { currentCustomer, customerApiFor } from "@/server/customer";
import { rateLimit } from "@/server/rate-limit";
import { clientAddress } from "@/server/request";
import { getStorefront } from "@/server/storefront";

/**
 * The wishlist ("Saved"). Guests keep their list in their own browser; a
 * signed-in shopper's list lives in their account. These actions are the
 * only way the browser reaches the account's list, always for the shopper
 * the session belongs to.
 */

export type WishlistSync = {
  /** The signed-in account the list belongs to, or null for a guest. */
  account: string | null;
  ids: string[];
};

/**
 * Called once per visit while a shopper is signed in: moves anything they
 * saved as a guest on this device into their account, then returns the
 * account's whole list.
 */
export async function syncWishlistAction(guestIds: unknown): Promise<WishlistSync> {
  const { settings } = await getStorefront();
  const api = customerApiFor(settings);
  const customer = api ? await currentCustomer(settings) : null;
  if (!api || !customer) return { account: null, ids: [] };
  if (!rateLimit(`wishlist-sync:${customer.id}`, 30, 15 * 60 * 1000).ok) {
    return { account: customer.id, ids: await api.savedProducts(customer.id).catch(() => []) };
  }
  try {
    const incoming = parseSavedIds(guestIds);
    if (incoming.length > 0) await api.saveProducts(customer.id, incoming);
    return { account: customer.id, ids: await api.savedProducts(customer.id) };
  } catch (error) {
    console.error("[wishlist] could not sync:", error);
    return { account: customer.id, ids: parseSavedIds(guestIds) };
  }
}

/** Saves or removes one product in the signed-in shopper's account. */
export async function setSavedAction(productId: string, saved: boolean): Promise<{ ok: boolean }> {
  const [id] = parseSavedIds([productId]);
  if (!id) return { ok: false };
  const { settings } = await getStorefront();
  const api = customerApiFor(settings);
  const customer = api ? await currentCustomer(settings) : null;
  if (!api || !customer) return { ok: false };
  if (!rateLimit(`wishlist-set:${customer.id}:${await clientAddress()}`, 120, 15 * 60 * 1000).ok) return { ok: false };
  try {
    if (saved) await api.saveProducts(customer.id, [id]);
    else await api.unsaveProduct(customer.id, id);
    return { ok: true };
  } catch (error) {
    console.error("[wishlist] could not update:", error);
    return { ok: false };
  }
}

/** The published products among `ids`, in the same order (for the Saved page). */
export async function savedProductsAction(ids: unknown): Promise<Product[]> {
  const wanted = parseSavedIds(ids);
  if (wanted.length === 0) return [];
  const { catalog } = await getStorefront();
  const byId = new Map(catalog.products.filter((product) => product.status === "active").map((product) => [product.id, product]));
  return wanted.map((id) => byId.get(id)).filter((product): product is Product => product !== undefined);
}

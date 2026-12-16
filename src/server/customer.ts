import "server-only";
import { cookies } from "next/headers";
import { cache } from "react";
import type { Customer } from "@/lib/domain/rewards";
import type { StoreSettings } from "@/lib/domain/settings";
import { getBackend } from "@/server/backend";
import type { CustomerApi } from "@/server/backend/types";
import { publicDemoMode } from "@/server/env";

/**
 * Shopper accounts on the storefront. They exist only with the Supabase
 * backend, never in the public demo, and only while the owner keeps them on
 * (Settings → Customer accounts and rewards).
 */

export function customerApiFor(settings: StoreSettings): CustomerApi | null {
  if (!settings.rewards.accountsEnabled || publicDemoMode()) return null;
  try {
    return getBackend().customers ?? null;
  } catch {
    return null;
  }
}

/** The signed-in shopper for this request, or null. Never throws. */
export const currentCustomer = cache(async (settings: StoreSettings): Promise<Customer | null> => {
  const api = customerApiFor(settings);
  if (!api) return null;
  try {
    return await api.current();
  } catch (error) {
    console.error("[accounts] could not read the signed-in shopper:", error);
    return null;
  }
});

/**
 * Whether this request carries a sign-in session, judged from the cookie
 * alone (no network call), so every page can tell the browser cheaply. The
 * session itself is verified only where it is used.
 */
export async function hasSessionCookie(): Promise<boolean> {
  try {
    const store = await cookies();
    return store.getAll().some((cookie) => /^sb-.+-auth-token(\.\d+)?$/.test(cookie.name) && cookie.value !== "");
  } catch {
    return false;
  }
}

import "server-only";
import {
  discountAmount,
  discountProblem,
  normalizeCode,
  productDiscount,
  type DiscountCode,
  type DiscountProblem,
} from "@/lib/domain/discounts";
import { getBackend } from "@/server/backend";
import type { DiscountLookup } from "@/server/backend/types";
import { publicDemoMode } from "@/server/env";

/**
 * Discount codes on the storefront. They exist only with the Supabase
 * backend and never in the public demo. Codes are read with the secret key
 * on the server; the browser only ever learns about the one code it typed.
 */

export function discountLookup(): DiscountLookup | null {
  if (publicDemoMode()) return null;
  try {
    return getBackend().public.discounts ?? null;
  } catch {
    return null;
  }
}

/** Whether the checkout should offer a code field. Never throws. */
export async function discountsOffered(): Promise<boolean> {
  const lookup = discountLookup();
  if (!lookup) return false;
  try {
    return await lookup.anyActive();
  } catch {
    return false;
  }
}

export type DiscountCheck =
  | { ok: true; code: DiscountCode; amount: number; productPart: number }
  | { ok: false; problem: DiscountProblem };

/** Looks a typed code up and checks it against this order. */
export async function checkDiscount(
  typed: unknown,
  order: { subtotal: number; shippingFee: number; customerKeys: string[] },
): Promise<DiscountCheck> {
  const lookup = discountLookup();
  const normalized = normalizeCode(typed);
  if (!lookup || !normalized) return { ok: false, problem: "not_found" };
  const code = await lookup.find(normalized);
  const usedByCustomer =
    code !== null && code.oncePerCustomer && order.customerKeys.length > 0
      ? await lookup.usedBy(code.id, order.customerKeys)
      : false;
  const problem = discountProblem(code, { subtotal: order.subtotal, now: new Date(), usedByCustomer });
  if (problem || !code) return { ok: false, problem: problem ?? "not_found" };
  const amount = discountAmount(code, order.subtotal, order.shippingFee);
  return { ok: true, code, amount, productPart: productDiscount(code, amount) };
}

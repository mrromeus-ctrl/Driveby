import "server-only";
import {
  customerKeys,
  discountAmount,
  discountProblem,
  normalizeCode,
  productDiscount,
  type DiscountCode,
  type DiscountProblem,
} from "@/lib/domain/discounts";
import { referralsActive, type RewardsSettings } from "@/lib/domain/rewards";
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
export async function discountsOffered(rules: RewardsSettings): Promise<boolean> {
  const lookup = discountLookup();
  if (!lookup) return false;
  if (referralsActive(rules)) return true;
  try {
    return await lookup.anyActive();
  } catch {
    return false;
  }
}

export type DiscountCheck =
  | {
      ok: true;
      code: DiscountCode;
      amount: number;
      productPart: number;
      /** Set for a refer-a-friend code: whose it is and the points they'll get. */
      referral: { referrerId: string; points: number } | null;
    }
  | { ok: false; problem: DiscountProblem };

/**
 * Looks a typed code up and checks it against this order: the store's own
 * codes first, then customers' refer-a-friend codes.
 */
export async function checkDiscount(
  typed: unknown,
  order: { subtotal: number; shippingFee: number; customerKeys: string[] },
  rules: RewardsSettings,
): Promise<DiscountCheck> {
  const lookup = discountLookup();
  const normalized = normalizeCode(typed);
  if (!lookup || !normalized) return { ok: false, problem: "not_found" };
  const now = new Date();

  const code = await lookup.find(normalized);
  if (code) {
    const usedByCustomer =
      code.oncePerCustomer && order.customerKeys.length > 0 ? await lookup.usedBy(code.id, order.customerKeys) : false;
    const problem = discountProblem(code, { subtotal: order.subtotal, now, usedByCustomer });
    if (problem) return { ok: false, problem };
    const amount = discountAmount(code, order.subtotal, order.shippingFee);
    return { ok: true, code, amount, productPart: productDiscount(code, amount), referral: null };
  }

  if (!referralsActive(rules)) return { ok: false, problem: "not_found" };
  const owner = await lookup.findReferral(normalized);
  if (!owner) return { ok: false, problem: "not_found" };
  const ownerKeys = customerKeys(owner.customerId, { email: owner.email, phone: "" });
  if (order.customerKeys.some((key) => ownerKeys.includes(key))) return { ok: false, problem: "own_code" };
  if (await lookup.hasOrdered(order.customerKeys)) return { ok: false, problem: "first_order" };

  const referral = referralCode(normalized, rules.referralPercent);
  const amount = discountAmount(referral, order.subtotal, order.shippingFee);
  return {
    ok: true,
    code: referral,
    amount,
    productPart: amount,
    referral: { referrerId: owner.customerId, points: rules.referralPoints },
  };
}

/** A refer-a-friend code, shaped like one of the store's percent-off codes. */
function referralCode(code: string, percent: number): DiscountCode {
  return {
    id: "",
    code,
    kind: "percent",
    value: percent,
    minSubtotal: null,
    expiresAt: null,
    maxUses: null,
    oncePerCustomer: true,
    uses: 0,
    active: true,
    createdAt: new Date(0).toISOString(),
  };
}

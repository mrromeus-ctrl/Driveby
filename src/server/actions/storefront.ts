"use server";

import { after } from "next/server";

import { parseCartLines, quoteCart, type CartQuote } from "@/lib/domain/cart";
import { searchProducts, storefrontProducts, visibleCategories } from "@/lib/domain/catalog-query";
import { primaryImage, priceSummary } from "@/lib/domain/product";
import {
  buildOrder,
  checkoutErrors,
  checkoutSchema,
  type CheckoutErrorCode,
  type CheckoutErrors,
} from "@/lib/domain/checkout";
import { customerKeys, type DiscountKind, type DiscountProblem } from "@/lib/domain/discounts";
import { bestRedemption, pointsToEarn } from "@/lib/domain/rewards";
import { isWhatsAppConfigured } from "@/lib/domain/settings";
import { getBackend } from "@/server/backend";
import { randomToken, sha256 } from "@/server/crypto";
import { checkFormToken } from "@/server/form-token";
import { rateLimit } from "@/server/rate-limit";
import { currentCustomer } from "@/server/customer";
import { checkDiscount } from "@/server/discounts";
import { checkSlot } from "@/server/slots";
import { notifyOrderPlaced } from "@/server/emails";
import { clientAddress, siteOrigin } from "@/server/request";
import { getStorefront, getStorefrontFresh } from "@/server/storefront";

/**
 * Storefront actions. Nothing here trusts the browser: quantities are
 * re-parsed, prices and stock come from the catalog, and the checkout is
 * validated in full before an order exists.
 */

export async function quoteCartAction(rawLines: unknown, shippingMethodId: string | null = null): Promise<CartQuote> {
  const { settings, catalog } = await getStorefront();
  const methodId = typeof shippingMethodId === "string" ? shippingMethodId.slice(0, 40) : null;
  return quoteCart(parseCartLines(rawLines), catalog.products, settings, methodId);
}

export type SearchHit = {
  slug: string;
  name: string;
  imageUrl: string | null;
  price: number;
  compareAt: number | null;
  varies: boolean;
};

/** Instant results for the search panel: the first few matches. */
export async function searchAction(query: unknown): Promise<SearchHit[]> {
  if (typeof query !== "string" || query.trim().length < 2) return [];
  const { catalog } = await getStorefront();
  return searchProducts(storefrontProducts(catalog), query.slice(0, 100), visibleCategories(catalog))
    .slice(0, 6)
    .map((product) => {
      const price = priceSummary(product);
      return {
        slug: product.slug,
        name: product.name,
        imageUrl: primaryImage(product)?.url ?? null,
        price: price.min,
        compareAt: price.compareAt,
        varies: price.varies,
      };
    });
}

export type DiscountReply =
  | { ok: true; code: string; kind: DiscountKind; value: number; minSubtotal: number | null }
  | { ok: false; problem: DiscountProblem | "rate_limited" };

/**
 * The "Apply" button at checkout: is this code real and usable? The minimum
 * order is checked in the browser against the live total (and again here
 * when the order is placed), so the reply carries the code's rule.
 */
export async function checkDiscountAction(rawCode: unknown, contact: { email?: unknown; phone?: unknown } = {}): Promise<DiscountReply> {
  if (!rateLimit(`discount:${await clientAddress()}`, 15, 10 * 60 * 1000).ok) return { ok: false, problem: "rate_limited" };
  const { settings } = await getStorefront();
  const customer = await currentCustomer(settings);
  const keys = customerKeys(customer?.id ?? null, {
    email: typeof contact.email === "string" ? contact.email.slice(0, 120) : "",
    phone: typeof contact.phone === "string" ? contact.phone.slice(0, 30) : "",
  });
  try {
    const result = await checkDiscount(
      rawCode,
      { subtotal: Number.MAX_SAFE_INTEGER, shippingFee: 0, customerKeys: keys },
      settings.rewards,
    );
    if (!result.ok) return result;
    const { code } = result;
    return { ok: true, code: code.code, kind: code.kind, value: code.value, minSubtotal: code.minSubtotal };
  } catch (error) {
    console.error("[checkout] could not check a discount code:", error);
    return { ok: false, problem: "not_found" };
  }
}

export type PlaceOrderResult =
  | { ok: true; orderUrl: string }
  | {
      ok: false;
      errors: CheckoutErrors;
      message?: "rate_limited" | "failed" | "cart_changed" | "points_changed" | "discount_invalid";
      /** Why the discount code was refused, with "discount_invalid". */
      discountProblem?: DiscountProblem;
      quote?: CartQuote;
    };

export async function placeOrderAction(raw: Record<string, unknown>): Promise<PlaceOrderResult> {
  // Honeypot: a field people never see. Bots fill it; reply like a failure.
  if (typeof raw.company === "string" && raw.company.trim() !== "") {
    return { ok: false, errors: {}, message: "failed" };
  }
  if (!(await checkFormToken(raw.formToken))) {
    return { ok: false, errors: {}, message: "failed" };
  }
  const limit = rateLimit(`order:${await clientAddress()}`, 6, 10 * 60 * 1000);
  if (!limit.ok) return { ok: false, errors: {}, message: "rate_limited" };

  const parsed = checkoutSchema.safeParse(raw);
  if (!parsed.success) {
    const errors: CheckoutErrors = {};
    for (const issue of parsed.error.issues) {
      const field = String(issue.path[0] ?? "form") as keyof CheckoutErrors;
      errors[field] ??= issue.message as CheckoutErrorCode;
    }
    return { ok: false, errors };
  }

  const input = parsed.data;
  // Fresh data, not the storefront cache: an order must use current prices.
  const { settings, catalog } = await getStorefrontFresh();
  const quote = quoteCart(input.lines, catalog.products, settings, input.shippingMethodId);
  const errors = checkoutErrors(input, settings, quote);
  if (Object.keys(errors).length > 0) {
    return {
      ok: false,
      errors,
      message: errors.form === "cart_changed" ? "cart_changed" : undefined,
      quote,
    };
  }

  // The delivery window must still be on offer, with room left.
  const slot = await checkSlot(settings, input.deliverySlot);
  if (!slot.ok) return { ok: false, errors: { deliverySlot: slot.error }, quote };

  // A signed-in shopper's order earns points, and may spend them. The
  // balance is the server's, never the browser's; the database checks it
  // again as it takes the points (see the customer_rewards migration).
  const customer = await currentCustomer(settings);

  // A discount code comes off first; the database checks its limits again
  // as it saves the order (see the discount_codes migration).
  let discount = null;
  let referral: { referrerId: string; points: number } | null = null;
  if (input.discountCode.trim() !== "") {
    const check = await checkDiscount(input.discountCode, {
      subtotal: quote.subtotal,
      shippingFee: quote.shipping?.fee ?? 0,
      customerKeys: customerKeys(customer?.id ?? null, { email: input.email, phone: input.phone }),
    }, settings.rewards).catch((error) => {
      console.error("[checkout] could not check a discount code:", error);
      return { ok: false as const, problem: "not_found" as const };
    });
    if (!check.ok) return { ok: false, errors: {}, message: "discount_invalid", discountProblem: check.problem, quote };
    discount = {
      codeId: check.code.id || null,
      code: check.code.code,
      amount: check.amount,
      productPart: check.productPart,
    };
    referral = check.referral;
  }
  const productsLeft = Math.max(0, quote.subtotal - (discount?.productPart ?? 0));

  const rules = settings.rewards;
  const redemption =
    customer && input.usePoints ? bestRedemption(customer.points, productsLeft, rules) : { points: 0, discount: 0 };
  const order = buildOrder(input, quote, settings, new Date(), {
    whatsappConfigured: isWhatsAppConfigured(settings),
    rewards: customer
      ? {
          customerId: customer.id,
          redemption,
          pointsToEarn: pointsToEarn(productsLeft, redemption.discount, rules),
        }
      : null,
    discount,
    referral,
    deliverySlot: slot.slot,
  });

  const token = randomToken();
  try {
    const backend = getBackend();
    const created = await backend.public.createOrder(order, sha256(token));
    const orderUrl = `/orders/${created.id}?key=${token}`;
    // Emails go out after the reply, so checkout never waits on them.
    const origin = await siteOrigin(settings);
    after(async () => {
      try {
        const saved = await backend.public.findCustomerOrder(created.id, sha256(token));
        if (saved) await notifyOrderPlaced(saved, settings, { origin, orderUrl: `${origin}${orderUrl}` });
      } catch (error) {
        console.error("[email] order emails failed:", error);
      }
    });
    return { ok: true, orderUrl };
  } catch (error) {
    if (error instanceof Error && /not enough points/i.test(error.message)) {
      return { ok: false, errors: {}, message: "points_changed" };
    }
    if (error instanceof Error && /time slot full/i.test(error.message)) {
      return { ok: false, errors: { deliverySlot: "slot_full" } };
    }
    if (error instanceof Error && /discount code|referral code/i.test(error.message)) {
      const problem: DiscountProblem = /expired/.test(error.message)
        ? "expired"
        : /used up/.test(error.message)
          ? "used_up"
          : /minimum/.test(error.message)
            ? "minimum"
            : /already used/.test(error.message)
              ? "already_used"
              : /first order/.test(error.message)
                ? "first_order"
                : /own/.test(error.message)
                  ? "own_code"
                  : "not_found";
      return { ok: false, errors: {}, message: "discount_invalid", discountProblem: problem };
    }
    console.error("[checkout] order could not be saved:", error);
    return { ok: false, errors: {}, message: "failed" };
  }
}

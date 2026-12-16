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
import { bestRedemption, pointsToEarn } from "@/lib/domain/rewards";
import { isWhatsAppConfigured } from "@/lib/domain/settings";
import { getBackend } from "@/server/backend";
import { randomToken, sha256 } from "@/server/crypto";
import { checkFormToken } from "@/server/form-token";
import { rateLimit } from "@/server/rate-limit";
import { currentCustomer } from "@/server/customer";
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

export type PlaceOrderResult =
  | { ok: true; orderUrl: string }
  | {
      ok: false;
      errors: CheckoutErrors;
      message?: "rate_limited" | "failed" | "cart_changed" | "points_changed";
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

  // A signed-in shopper's order earns points, and may spend them. The
  // balance is the server's, never the browser's; the database checks it
  // again as it takes the points (see the customer_rewards migration).
  const customer = await currentCustomer(settings);
  const rules = settings.rewards;
  const redemption =
    customer && input.usePoints ? bestRedemption(customer.points, quote.subtotal, rules) : { points: 0, discount: 0 };
  const order = buildOrder(input, quote, settings, new Date(), {
    whatsappConfigured: isWhatsAppConfigured(settings),
    rewards: customer
      ? {
          customerId: customer.id,
          redemption,
          pointsToEarn: pointsToEarn(quote.subtotal, redemption.discount, rules),
        }
      : null,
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
    console.error("[checkout] order could not be saved:", error);
    return { ok: false, errors: {}, message: "failed" };
  }
}

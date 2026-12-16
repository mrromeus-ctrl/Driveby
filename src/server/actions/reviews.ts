"use server";

import { z } from "zod";
import { reviewInputSchema, type ReviewStatus } from "@/lib/domain/reviews";
import { currentCustomer, customerApiFor } from "@/server/customer";
import { rateLimit } from "@/server/rate-limit";
import { getStorefront } from "@/server/storefront";

/**
 * Writing a review, from a product page. The page itself is the same for
 * everyone; whether this shopper may review is asked here, for the shopper
 * the session belongs to. The database checks it again as it saves.
 */

export type MyReview =
  | { state: "off" }
  | { state: "signed_out" }
  | { state: "not_eligible" }
  | { state: "eligible"; review: { rating: number; body: string; status: ReviewStatus } | null };

const productId = z.uuid();

export async function myReviewAction(rawProductId: unknown): Promise<MyReview> {
  const id = productId.safeParse(rawProductId);
  if (!id.success) return { state: "off" };
  const { settings } = await getStorefront();
  const api = customerApiFor(settings);
  if (!api?.myReview) return { state: "off" };
  const customer = await currentCustomer(settings);
  if (!customer) return { state: "signed_out" };
  try {
    const mine = await api.myReview(customer.id, id.data);
    if (!mine.eligible && !mine.review) return { state: "not_eligible" };
    return {
      state: "eligible",
      review: mine.review ? { rating: mine.review.rating, body: mine.review.body, status: mine.review.status } : null,
    };
  } catch (error) {
    console.error("[reviews] could not check a shopper's review:", error);
    return { state: "off" };
  }
}

export type SubmitReviewResult = { ok: true } | { ok: false; reason: "invalid" | "not_eligible" | "rate_limited" | "failed" };

export async function submitReviewAction(rawProductId: unknown, raw: unknown): Promise<SubmitReviewResult> {
  const id = productId.safeParse(rawProductId);
  const input = reviewInputSchema.safeParse(raw);
  if (!id.success || !input.success) return { ok: false, reason: "invalid" };
  const { settings } = await getStorefront();
  const api = customerApiFor(settings);
  const customer = api?.submitReview ? await currentCustomer(settings) : null;
  if (!api?.submitReview || !customer) return { ok: false, reason: "not_eligible" };
  if (!rateLimit(`review:${customer.id}`, 10, 60 * 60 * 1000).ok) return { ok: false, reason: "rate_limited" };
  try {
    await api.submitReview(id.data, input.data.rating, input.data.body);
    return { ok: true };
  } catch (error) {
    if (error instanceof Error && /only customers who bought/i.test(error.message)) return { ok: false, reason: "not_eligible" };
    console.error("[reviews] could not save a review:", error);
    return { ok: false, reason: "failed" };
  }
}

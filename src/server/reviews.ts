import "server-only";
import { summarize, type RatingSummary, type Review } from "@/lib/domain/reviews";
import { getBackend } from "@/server/backend";
import { publicDemoMode } from "@/server/env";

/** Approved reviews for a product page; null where reviews aren't available. Never throws. */
export async function productReviews(
  productId: string,
  limit = 20,
): Promise<{ summary: RatingSummary; ratings: number[]; reviews: Review[] } | null> {
  if (publicDemoMode()) return null;
  try {
    const reviews = getBackend().public.reviews;
    if (!reviews) return null;
    const loaded = await reviews.forProduct(productId, limit);
    return { summary: summarize(loaded.ratings), ...loaded };
  } catch (error) {
    console.error("[reviews] could not load reviews:", error);
    return null;
  }
}

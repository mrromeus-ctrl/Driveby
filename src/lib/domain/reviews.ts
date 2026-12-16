import { z } from "zod";

/**
 * ===========================================================================
 *  PRODUCT REVIEWS
 * ===========================================================================
 *
 *  A star rating and a comment from a customer who received the product.
 *  Every review waits for the owner's approval; the shop shows approved
 *  ones only. Who may review is checked by the database (product_reviews
 *  migration), not here.
 */

export const REVIEW_STATUSES = ["pending", "approved", "hidden"] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

export type Review = {
  id: string;
  productId: string;
  rating: number;
  body: string;
  /** "Cara M." */
  author: string;
  status: ReviewStatus;
  createdAt: string;
};

/** A review as the dashboard lists it. */
export type AdminReview = Review & { productName: string; productSlug: string; customerEmail: string };

export type RatingSummary = { average: number; count: number };

export const MAX_REVIEW_LENGTH = 2000;

export const reviewInputSchema = z.object({
  rating: z.coerce.number().int().min(1).max(5),
  body: z.string().trim().max(MAX_REVIEW_LENGTH).default(""),
});

export function summarize(ratings: number[]): RatingSummary {
  const valid = ratings.filter((rating) => rating >= 1 && rating <= 5);
  if (valid.length === 0) return { average: 0, count: 0 };
  const average = valid.reduce((sum, rating) => sum + rating, 0) / valid.length;
  return { average: Math.round(average * 10) / 10, count: valid.length };
}

/** How many reviews gave each star rating, 5 stars first. */
export function ratingBreakdown(ratings: number[]): { stars: number; count: number }[] {
  return [5, 4, 3, 2, 1].map((stars) => ({ stars, count: ratings.filter((rating) => rating === stars).length }));
}

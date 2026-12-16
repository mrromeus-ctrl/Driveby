import { describe, expect, it } from "vitest";
import { ratingBreakdown, reviewInputSchema, summarize } from "./reviews";

describe("reviews", () => {
  it("averages ratings to one decimal and ignores impossible ones", () => {
    expect(summarize([5, 4, 4])).toEqual({ average: 4.3, count: 3 });
    expect(summarize([])).toEqual({ average: 0, count: 0 });
    expect(summarize([0, 9, 5])).toEqual({ average: 5, count: 1 });
  });

  it("counts each star rating", () => {
    expect(ratingBreakdown([5, 5, 1])).toEqual([
      { stars: 5, count: 2 },
      { stars: 4, count: 0 },
      { stars: 3, count: 0 },
      { stars: 2, count: 0 },
      { stars: 1, count: 1 },
    ]);
  });

  it("accepts 1 to 5 stars and an optional comment", () => {
    expect(reviewInputSchema.parse({ rating: "4", body: "  Nice  " })).toEqual({ rating: 4, body: "Nice" });
    expect(reviewInputSchema.parse({ rating: 5 }).body).toBe("");
    expect(reviewInputSchema.safeParse({ rating: 0 }).success).toBe(false);
    expect(reviewInputSchema.safeParse({ rating: 3.5 }).success).toBe(false);
    expect(reviewInputSchema.safeParse({ rating: 3, body: "x".repeat(2001) }).success).toBe(false);
  });
});

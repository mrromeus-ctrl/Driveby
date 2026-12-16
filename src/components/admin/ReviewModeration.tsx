"use client";

import { Eye, EyeOff, MessageSquareText, Star } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { buttonClass } from "@/components/ui/button";
import type { AdminReview, ReviewStatus } from "@/lib/domain/reviews";
import { deleteReviewAction, setReviewStatusAction } from "@/server/actions/admin";
import { ConfirmButton, EmptyState, Panel, useToast } from "./ui";

const EMPTY: Record<ReviewStatus, string> = {
  pending: "No reviews are waiting. New ones from customers appear here first.",
  approved: "No published reviews yet.",
  hidden: "No hidden reviews.",
};

export function ReviewModeration({ reviews, status, preview }: { reviews: AdminReview[]; status: ReviewStatus; preview: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const date = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });

  async function move(review: AdminReview, to: ReviewStatus) {
    setBusy(review.id);
    const result = await setReviewStatusAction(review.id, to);
    setBusy(null);
    if (!result.ok) return toast("danger", result.error);
    toast("success", to === "approved" ? "Review published" : to === "hidden" ? "Review hidden" : "Review moved back");
    router.refresh();
  }

  async function remove(review: AdminReview) {
    const result = await deleteReviewAction(review.id);
    if (!result.ok) return toast("danger", result.error);
    toast("success", "Review deleted");
    router.refresh();
  }

  if (reviews.length === 0) {
    return (
      <Panel>
        <EmptyState icon={<MessageSquareText size={20} />} title="Nothing here">
          {EMPTY[status]}
        </EmptyState>
      </Panel>
    );
  }

  return (
    <Panel padded={false}>
      <ul className="divide-y divide-line">
        {reviews.map((review) => (
          <li key={review.id} className="px-5 py-4" data-testid="review-row">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="flex items-center gap-2">
                  <span className="inline-flex text-accent" aria-label={`${review.rating} out of 5 stars`}>
                    {[1, 2, 3, 4, 5].map((star) => (
                      <Star key={star} size={15} strokeWidth={1.6} className={star <= review.rating ? "fill-current" : "text-line-strong"} />
                    ))}
                  </span>
                  {review.productSlug ? (
                    <Link href={`/products/${review.productSlug}#reviews`} className="truncate text-sm font-semibold hover:underline" target="_blank">
                      {review.productName}
                    </Link>
                  ) : (
                    <span className="text-sm font-semibold">{review.productName || "Deleted product"}</span>
                  )}
                </p>
                <p className="mt-0.5 text-xs text-ink-3">
                  Shown as <span className="font-medium text-ink-2">{review.author}</span>
                  {review.customerEmail && <> · {review.customerEmail}</>} · {date.format(new Date(review.createdAt))}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                {status !== "approved" && (
                  <button
                    type="button"
                    className={buttonClass({ size: "sm" })}
                    disabled={preview || busy === review.id}
                    onClick={() => move(review, "approved")}
                    data-testid="approve-review"
                  >
                    <Eye size={14} /> Publish
                  </button>
                )}
                {status !== "hidden" && (
                  <button
                    type="button"
                    className={buttonClass({ variant: "outline", size: "sm" })}
                    disabled={preview || busy === review.id}
                    onClick={() => move(review, "hidden")}
                  >
                    <EyeOff size={14} /> Hide
                  </button>
                )}
                <ConfirmButton
                  size="sm"
                  variant="ghost"
                  className="text-danger"
                  disabled={preview || busy === review.id}
                  title="Delete this review?"
                  description="It's removed for good. The customer can write a new one, which will wait for your approval."
                  confirmLabel="Delete review"
                  onConfirm={() => remove(review)}
                >
                  Delete
                </ConfirmButton>
              </div>
            </div>
            {review.body ? (
              <p className="mt-3 whitespace-pre-line text-sm leading-relaxed">{review.body}</p>
            ) : (
              <p className="mt-3 text-sm italic text-ink-3">Stars only, no comment.</p>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

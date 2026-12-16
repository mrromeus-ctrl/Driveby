"use client";

import { Star } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useState } from "react";
import { buttonClass } from "@/components/ui/button";
import { MAX_REVIEW_LENGTH } from "@/lib/domain/reviews";
import { myReviewAction, submitReviewAction, type MyReview, type SubmitReviewResult } from "@/server/actions/reviews";
import { useStore } from "./StoreProvider";

/** Five stars, filled to a rating (rounded to the nearest half). */
export function Stars({ rating, size = 16, label }: { rating: number; size?: number; label?: string }) {
  const rounded = Math.round(rating * 2) / 2;
  return (
    <span className="inline-flex items-center gap-0.5 text-accent" role="img" aria-label={label}>
      {[1, 2, 3, 4, 5].map((star) => (
        <span key={star} className="relative inline-block" style={{ width: size, height: size }} aria-hidden="true">
          <Star size={size} strokeWidth={1.6} className="absolute inset-0 text-line-strong" />
          {rounded >= star - 0.5 && (
            <span className="absolute inset-y-0 start-0 overflow-hidden" style={{ width: rounded >= star ? size : size / 2 }}>
              <Star size={size} strokeWidth={1.6} className="fill-current" />
            </span>
          )}
        </span>
      ))}
    </span>
  );
}

/**
 * Writing or editing a review. The product page is the same for everyone,
 * so whether this shopper may review is asked once it's in the browser.
 */
export function ReviewForm({ productId }: { productId: string }) {
  const { t } = useStore();
  const [mine, setMine] = useState<MyReview | null>(null);
  const [open, setOpen] = useState(false);
  const [rating, setRating] = useState(0);
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<SubmitReviewResult | null>(null);
  const bodyId = useId();

  useEffect(() => {
    let live = true;
    myReviewAction(productId)
      .then((reply) => {
        if (!live) return;
        setMine(reply);
        if (reply.state === "eligible" && reply.review) {
          setRating(reply.review.rating);
          setBody(reply.review.body);
        }
      })
      .catch(() => live && setMine({ state: "off" }));
    return () => {
      live = false;
    };
  }, [productId]);

  if (!mine || mine.state === "off") return null;
  if (mine.state === "signed_out") {
    return (
      <p className="text-sm text-ink-2">
        {t.reviews.signIn}{" "}
        <Link href={`/account/login?next=${encodeURIComponent(window.location.pathname)}`} className="font-semibold text-ink underline underline-offset-4">
          {t.reviews.logIn}
        </Link>
      </p>
    );
  }
  if (mine.state === "not_eligible") return <p className="text-sm text-ink-3">{t.reviews.notEligible}</p>;
  if (result?.ok) {
    return (
      <p role="status" className="rounded-card bg-canvas p-4 text-sm font-medium" data-testid="review-thanks">
        {t.reviews.thanks}
      </p>
    );
  }

  const existing = mine.review;
  if (!open) {
    return (
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={buttonClass({ variant: "outline" })} onClick={() => setOpen(true)} data-testid="write-review">
          {existing ? t.reviews.edit : t.reviews.write}
        </button>
        {existing && (
          <span className="text-sm text-ink-3">
            {existing.status === "pending" ? t.reviews.pending : existing.status === "approved" ? t.reviews.published : t.reviews.hidden}
          </span>
        )}
      </div>
    );
  }

  async function send(event: React.FormEvent) {
    event.preventDefault();
    if (rating < 1) {
      setResult({ ok: false, reason: "invalid" });
      return;
    }
    setSending(true);
    try {
      setResult(await submitReviewAction(productId, { rating, body }));
    } catch {
      setResult({ ok: false, reason: "failed" });
    } finally {
      setSending(false);
    }
  }

  return (
    <form onSubmit={send} className="max-w-xl space-y-4 rounded-card border border-line p-5" data-testid="review-form">
      <fieldset>
        <legend className="mb-2 text-sm font-medium">{t.reviews.yourRating}</legend>
        <div className="flex gap-1" role="radiogroup">
          {[1, 2, 3, 4, 5].map((star) => (
            <button
              key={star}
              type="button"
              role="radio"
              aria-checked={rating === star}
              aria-label={t.reviews.stars(star)}
              onClick={() => {
                setRating(star);
                setResult(null);
              }}
              className="rounded p-0.5 text-accent"
              data-testid={`rate-${star}`}
            >
              <Star size={28} strokeWidth={1.5} className={star <= rating ? "fill-current" : "text-line-strong"} />
            </button>
          ))}
        </div>
      </fieldset>
      <div>
        <label htmlFor={bodyId} className="mb-1.5 flex justify-between text-sm font-medium">
          {t.reviews.comment}
          <span className="text-xs font-normal text-ink-3">{t.common.optional}</span>
        </label>
        <textarea
          id={bodyId}
          rows={4}
          maxLength={MAX_REVIEW_LENGTH}
          value={body}
          placeholder={t.reviews.commentPlaceholder}
          onChange={(event) => setBody(event.target.value)}
          className="w-full rounded-[var(--radius-control)] border border-line-strong bg-paper px-3.5 py-3 text-[0.95rem] outline-none placeholder:text-ink-3 focus:border-ink"
          data-testid="review-body"
        />
      </div>
      {result && !result.ok && (
        <p role="alert" className="text-sm font-medium text-danger">
          {t.reviews.errors[result.reason]}
        </p>
      )}
      <div className="flex items-center gap-3">
        <button type="submit" disabled={sending} className={buttonClass({ variant: "dark" })} data-testid="send-review">
          {sending ? t.reviews.sending : t.reviews.send}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="text-sm font-semibold underline underline-offset-4">
          {t.common.close}
        </button>
      </div>
      <p className="text-xs text-ink-3">{t.reviews.moderated}</p>
    </form>
  );
}

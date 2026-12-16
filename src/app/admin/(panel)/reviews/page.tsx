import type { Metadata } from "next";
import Link from "next/link";
import { ReviewModeration } from "@/components/admin/ReviewModeration";
import { Notice, PageHeader } from "@/components/admin/ui";
import { REVIEW_STATUSES, type ReviewStatus } from "@/lib/domain/reviews";
import { requireAdmin } from "@/server/admin";

export const metadata: Metadata = { title: "Reviews" };

const PAGE_SIZE = 30;
const TABS: Record<ReviewStatus, string> = { pending: "Waiting", approved: "Published", hidden: "Hidden" };

type Props = { searchParams: Promise<{ status?: string; page?: string }> };

export default async function ReviewsPage({ searchParams }: Props) {
  const params = await searchParams;
  const admin = await requireAdmin();
  const status: ReviewStatus = (REVIEW_STATUSES as readonly string[]).includes(params.status ?? "")
    ? (params.status as ReviewStatus)
    : "pending";
  const page = Math.max(1, Number(params.page) || 1);
  const list = admin.listReviews ? await admin.listReviews({ status, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }) : null;
  const pages = list ? Math.max(1, Math.ceil(list.total / PAGE_SIZE)) : 1;

  return (
    <>
      <PageHeader
        title="Reviews"
        description="Star ratings and comments from customers who received the product. Each one waits here until you publish it."
      />
      {!list ? (
        <Notice tone="info">Reviews need the store to be connected to Supabase.</Notice>
      ) : (
        <>
          <nav aria-label="Review status" className="mb-4 flex flex-wrap gap-2">
            {REVIEW_STATUSES.map((candidate) => (
              <Link
                key={candidate}
                href={`/admin/reviews?status=${candidate}`}
                aria-current={candidate === status ? "page" : undefined}
                className={`inline-flex h-9 items-center gap-2 rounded-full border px-4 text-sm font-medium ${
                  candidate === status ? "border-ink bg-ink text-paper" : "border-line-strong bg-paper hover:border-ink"
                }`}
              >
                {TABS[candidate]}
                <span className="font-mono text-xs opacity-70">{list.counts[candidate]}</span>
              </Link>
            ))}
          </nav>
          <ReviewModeration reviews={list.reviews} status={status} preview={Boolean(admin.preview)} />
          {pages > 1 && (
            <div className="mt-4 flex items-center justify-between text-sm">
              {page > 1 ? <Link href={`/admin/reviews?status=${status}&page=${page - 1}`}>← Newer</Link> : <span />}
              <span className="text-ink-3">
                Page {page} of {pages}
              </span>
              {page < pages ? <Link href={`/admin/reviews?status=${status}&page=${page + 1}`}>Older →</Link> : <span />}
            </div>
          )}
        </>
      )}
    </>
  );
}

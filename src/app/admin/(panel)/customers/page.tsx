import { Search, UsersRound } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { EmptyState, Notice, PageHeader, Panel } from "@/components/admin/ui";
import { formatMoney } from "@/lib/domain/money";
import { pointsValue } from "@/lib/domain/rewards";
import { requireAdmin } from "@/server/admin";

export const metadata: Metadata = { title: "Customers" };

const PAGE_SIZE = 50;

type Props = { searchParams: Promise<{ q?: string; page?: string }> };

export default async function CustomersPage({ searchParams }: Props) {
  const params = await searchParams;
  const admin = await requireAdmin();
  const page = Math.max(1, Number(params.page) || 1);
  const search = params.q?.trim().slice(0, 80) ?? "";
  const settings = await admin.loadSettings();
  const money = { currency: settings.store.currency, locale: "en" };
  const list = admin.listCustomers
    ? await admin.listCustomers({ search, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE })
    : null;
  const pages = list ? Math.max(1, Math.ceil(list.total / PAGE_SIZE)) : 1;
  const href = (next: number) => `/admin/customers?${new URLSearchParams({ ...(search ? { q: search } : {}), page: String(next) })}`;
  const joined = new Intl.DateTimeFormat("en", { dateStyle: "medium" });

  return (
    <>
      <PageHeader
        title="Customers"
        description="Shoppers who created an account, and their reward points. Points are added when you mark their order Completed."
      />

      {!list ? (
        <Notice tone="info">Customer accounts need the store to be connected to Supabase.</Notice>
      ) : (
        <>
          <form className="relative mb-4 lg:w-80" role="search">
            <Search size={16} className="pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-ink-3" />
            <input
              name="q"
              defaultValue={search}
              placeholder="Name or email"
              aria-label="Search customers"
              className="h-10 w-full rounded-full border border-line-strong bg-paper pe-4 ps-9 text-sm outline-none focus:border-ink"
            />
          </form>
          <Panel padded={false}>
            {list.customers.length === 0 ? (
              <EmptyState icon={<UsersRound size={20} />} title={search ? "No customers match that search" : "No customer accounts yet"}>
                {search
                  ? "Try part of their name or email."
                  : "When shoppers sign up from the account icon in your shop's header, they appear here."}
              </EmptyState>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[36rem] text-sm">
                  <thead className="border-b border-line text-xs text-ink-3">
                    <tr>
                      <th scope="col" className="px-5 py-3 text-start font-medium">Customer</th>
                      <th scope="col" className="px-3 py-3 text-start font-medium">Joined</th>
                      <th scope="col" className="px-5 py-3 text-end font-medium">Points</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {list.customers.map((customer) => (
                      <tr key={customer.id}>
                        <td className="px-5 py-3.5">
                          <p className="font-medium">{customer.name || "—"}</p>
                          <p className="text-xs text-ink-3" dir="ltr">
                            {customer.email}
                          </p>
                        </td>
                        <td className="px-3 py-3.5 text-ink-2">{joined.format(new Date(customer.createdAt))}</td>
                        <td className="px-5 py-3.5 text-end">
                          <p className="font-mono font-semibold">{customer.points}</p>
                          <p className="text-xs text-ink-3">
                            worth {formatMoney(pointsValue(customer.points, settings.rewards), money, "full")}
                          </p>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
          {pages > 1 && (
            <nav className="mt-6 flex items-center justify-between text-sm" aria-label="Pagination">
              <span className="text-ink-3">
                Page {page} of {pages} · {list.total} customers
              </span>
              <div className="flex gap-2">
                {page > 1 && (
                  <Link href={href(page - 1)} className="rounded-full border border-line-strong bg-paper px-4 py-2 font-medium">
                    Previous
                  </Link>
                )}
                {page < pages && (
                  <Link href={href(page + 1)} className="rounded-full border border-line-strong bg-paper px-4 py-2 font-medium">
                    Next
                  </Link>
                )}
              </div>
            </nav>
          )}
        </>
      )}
    </>
  );
}

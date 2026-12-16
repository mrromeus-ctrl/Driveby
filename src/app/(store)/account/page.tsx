import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { Gift } from "lucide-react";
import { Container } from "@/components/store/HomeSections";
import { ReferralCard } from "@/components/store/Referral";
import { formatMoney } from "@/lib/domain/money";
import { pointsValue, referralsActive } from "@/lib/domain/rewards";
import { moneyFormatOf } from "@/lib/domain/settings";
import { getDictionary, intlLocaleOf } from "@/lib/i18n";
import { customerSignOutAction } from "@/server/actions/account";
import { currentCustomer, customerApiFor } from "@/server/customer";
import { siteOrigin } from "@/server/request";
import { getStorefront } from "@/server/storefront";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata(): Promise<Metadata> {
  const { settings } = await getStorefront();
  return { title: getDictionary(settings.store.language).account.title, robots: { index: false } };
}

export default async function AccountPage({ searchParams }: Props) {
  const { settings } = await getStorefront();
  const api = customerApiFor(settings);
  if (!api) notFound();
  const customer = await currentCustomer(settings);
  if (!customer) redirect("/account/login");

  const t = getDictionary(settings.store.language);
  const money = moneyFormatOf(settings);
  const rules = settings.rewards;
  const query = await searchParams;
  const welcome = query.welcome === "1";
  const passwordReset = query.reset === "1";
  const [history, orders] = await Promise.all([
    rules.enabled ? api.history(customer.id, 30) : Promise.resolve([]),
    api.orders(customer.id, 20),
  ]);
  const date = new Intl.DateTimeFormat(intlLocaleOf(settings.store.language), { dateStyle: "medium" });
  const worth = pointsValue(customer.points, rules);
  const displayName = customer.name || customer.email;
  const referral =
    referralsActive(rules) && customer.referralCode
      ? { code: customer.referralCode, link: `${await siteOrigin(settings)}/?ref=${customer.referralCode}` }
      : null;

  return (
    <Container className="pt-8 pb-4 sm:pt-12">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">{t.account.title}</p>
          <h1 className="display mt-2 text-[clamp(2rem,5vw,3rem)]">
            {welcome ? t.account.welcome(displayName) : t.account.hello(displayName)}
          </h1>
          <p className="mt-1 text-sm text-ink-3" dir="ltr">
            {customer.email}
          </p>
          {passwordReset && (
            <p role="status" className="mt-3 text-sm font-medium text-accent-text" data-testid="password-reset-done">
              {t.account.resetDone}
            </p>
          )}
        </div>
        <form action={customerSignOutAction}>
          <button type="submit" className="text-sm font-semibold underline underline-offset-4 hover:text-ink-2">
            {t.account.logOut}
          </button>
        </form>
      </div>

      <div className="mt-10 grid gap-8 lg:grid-cols-[22rem_minmax(0,1fr)] lg:gap-12">
        {(rules.enabled || referral) && (
          <section className="space-y-6">
            {rules.enabled && (
              <>
                <div className="rounded-card bg-accent p-6 text-accent-ink" data-testid="points-balance">
                  <p className="flex items-center gap-2 text-sm font-medium opacity-90">
                    <Gift size={17} strokeWidth={1.8} /> {t.account.pointsTitle}
                  </p>
                  <p className="display mt-3 text-5xl">{customer.points}</p>
                  <p className="mt-1 text-sm opacity-90">
                    {worth > 0
                      ? t.account.pointsWorth(formatMoney(worth, money, "full"))
                      : t.account.pointsToGo(rules.redeemPoints - (customer.points % rules.redeemPoints))}
                  </p>
                </div>
                <div className="rounded-card border border-line p-5">
                  <h2 className="font-semibold">{t.account.howItWorks}</h2>
                  <ul className="mt-3 space-y-2 text-sm leading-relaxed text-ink-2">
                    {rules.pointsPerUnit > 0 && (
                      <li>{t.account.earnRule(rules.pointsPerUnit, formatMoney(1, money, "full"))}</li>
                    )}
                    <li>{t.account.redeemRule(rules.redeemPoints, formatMoney(rules.redeemValue, money, "full"))}</li>
                    {rules.signupBonus > 0 && <li>{t.account.signupRule(rules.signupBonus)}</li>}
                    <li>{t.account.earnWhen}</li>
                  </ul>
                </div>
              </>
            )}
            {referral && (
              <ReferralCard
                code={referral.code}
                link={referral.link}
                percent={rules.referralPercent}
                points={rules.referralPoints}
              />
            )}
          </section>
        )}

        <div className="space-y-10">
          <section>
            <h2 className="mb-4 text-lg font-semibold">{t.account.ordersTitle}</h2>
            {orders.length === 0 ? (
              <p className="text-sm text-ink-3">{t.account.ordersEmpty}</p>
            ) : (
              <ul className="divide-y divide-line rounded-card border border-line">
                {orders.map((order) => (
                  <li key={order.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-4 text-sm">
                    <span>
                      <span className="block font-semibold">{t.order.number(order.number)}</span>
                      <span className="block text-ink-3">
                        {date.format(new Date(order.createdAt))} · {t.common.items(order.itemCount)}
                      </span>
                    </span>
                    <span className="text-end">
                      <span className="block font-mono">{formatMoney(order.total, money, "full")}</span>
                      <span className="block text-ink-3">{t.order.customerStatus[order.status]}</span>
                      {rules.enabled && order.rewards && order.rewards.pointsToEarn > 0 &&
                        !["cancelled", "discarded"].includes(order.status) && (
                          <span className="block text-xs font-medium text-accent-text">
                            {order.rewards.credited
                              ? t.account.orderEarned(order.rewards.pointsToEarn)
                              : t.account.orderWillEarn(order.rewards.pointsToEarn)}
                          </span>
                        )}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {rules.enabled && (
            <section>
              <h2 className="mb-4 text-lg font-semibold">{t.account.historyTitle}</h2>
              {history.length === 0 ? (
                <p className="text-sm text-ink-3">{t.account.historyEmpty}</p>
              ) : (
                <ul className="divide-y divide-line rounded-card border border-line" data-testid="points-history">
                  {history.map((event) => (
                    <li key={event.id} className="flex items-center justify-between gap-4 px-5 py-3 text-sm">
                      <span>
                        <span className="block font-medium">
                          {t.account.history[event.kind]}
                          {event.orderNumber !== null && ` · ${t.order.number(event.orderNumber)}`}
                        </span>
                        <span className="block text-ink-3">{date.format(new Date(event.createdAt))}</span>
                      </span>
                      <span className={`font-mono font-semibold ${event.points > 0 ? "text-accent-text" : "text-ink-2"}`} dir="ltr">
                        {event.points > 0 ? `+${event.points}` : `−${Math.abs(event.points)}`}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </div>
      </div>
    </Container>
  );
}

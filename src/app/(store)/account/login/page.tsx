import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { LogInForm } from "@/components/store/AccountForms";
import { Container } from "@/components/store/HomeSections";
import { getDictionary } from "@/lib/i18n";
import { currentCustomer, customerApiFor } from "@/server/customer";
import { emailReady } from "@/server/email";
import { getStorefront } from "@/server/storefront";
import { nextPath } from "../next";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata(): Promise<Metadata> {
  const { settings } = await getStorefront();
  return { title: getDictionary(settings.store.language).account.logInTitle, robots: { index: false } };
}

export default async function LogInPage({ searchParams }: Props) {
  const { settings } = await getStorefront();
  if (!customerApiFor(settings)) notFound();
  const next = nextPath((await searchParams).next);
  if (await currentCustomer(settings)) redirect(next);
  const t = getDictionary(settings.store.language);
  const query = next === "/account" ? "" : `?next=${encodeURIComponent(next)}`;

  return (
    <Container className="max-w-md! pt-10 sm:pt-16">
      <h1 className="display text-[clamp(2rem,5vw,2.8rem)]">{t.account.logInTitle}</h1>
      <p className="mt-2 mb-8 text-ink-2">{t.account.logInIntro}</p>
      <LogInForm next={next} />
      {emailReady(settings) && (
        <p className="mt-4 text-sm">
          <Link href="/account/forgot" className="text-ink-2 underline underline-offset-4 hover:text-ink" data-testid="forgot-link">
            {t.account.forgotLink}
          </Link>
        </p>
      )}
      <p className="mt-6 text-sm text-ink-2">
        {t.account.noAccount}{" "}
        <Link href={`/account/signup${query}`} className="font-semibold text-ink underline underline-offset-4">
          {t.account.signUpTitle}
        </Link>
      </p>
    </Container>
  );
}

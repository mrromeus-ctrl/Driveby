import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ResetPasswordForm } from "@/components/store/AccountForms";
import { Container } from "@/components/store/HomeSections";
import { getDictionary } from "@/lib/i18n";
import { customerApiFor } from "@/server/customer";
import { getStorefront } from "@/server/storefront";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata(): Promise<Metadata> {
  const { settings } = await getStorefront();
  return {
    title: getDictionary(settings.store.language).account.resetTitle,
    robots: { index: false },
    // The link carries a one-time token: never pass it on to another site.
    referrer: "no-referrer",
  };
}

/**
 * Opening the emailed link only shows this form: the token is used when the
 * new password is submitted, so a mail scanner that "clicks" links first
 * can't spend it.
 */
export default async function ResetPasswordPage({ searchParams }: Props) {
  const { settings } = await getStorefront();
  if (!customerApiFor(settings)) notFound();
  const raw = (await searchParams).token;
  const token = typeof raw === "string" && /^[A-Za-z0-9_-]{10,200}$/.test(raw) ? raw : "";
  const t = getDictionary(settings.store.language);

  return (
    <Container className="max-w-md! pt-10 sm:pt-16">
      <h1 className="display text-[clamp(2rem,5vw,2.8rem)]">{t.account.resetTitle}</h1>
      <p className="mt-2 mb-8 text-ink-2">{token ? t.account.resetIntro : t.account.errors.expired}</p>
      {token ? (
        <ResetPasswordForm token={token} />
      ) : (
        <Link href="/account/forgot" className="font-semibold underline underline-offset-4">
          {t.account.requestNewLink}
        </Link>
      )}
    </Container>
  );
}

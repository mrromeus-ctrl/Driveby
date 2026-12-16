import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ForgotPasswordForm } from "@/components/store/AccountForms";
import { Container } from "@/components/store/HomeSections";
import { getDictionary } from "@/lib/i18n";
import { customerApiFor } from "@/server/customer";
import { emailReady } from "@/server/email";
import { getStorefront } from "@/server/storefront";

export async function generateMetadata(): Promise<Metadata> {
  const { settings } = await getStorefront();
  return { title: getDictionary(settings.store.language).account.forgotTitle, robots: { index: false } };
}

export default async function ForgotPasswordPage() {
  const { settings } = await getStorefront();
  if (!customerApiFor(settings)) notFound();
  const t = getDictionary(settings.store.language);
  const ready = emailReady(settings);

  return (
    <Container className="max-w-md! pt-10 sm:pt-16">
      <h1 className="display text-[clamp(2rem,5vw,2.8rem)]">{t.account.forgotTitle}</h1>
      {ready ? (
        <>
          <p className="mt-2 mb-8 text-ink-2">{t.account.forgotIntro}</p>
          <ForgotPasswordForm />
        </>
      ) : (
        <p className="mt-2 mb-8 text-ink-2" data-testid="forgot-unavailable">
          {t.account.forgotUnavailable(settings.contact.email)}
        </p>
      )}
      <p className="mt-6 text-sm text-ink-2">
        <Link href="/account/login" className="font-semibold text-ink underline underline-offset-4">
          {t.account.backToLogIn}
        </Link>
      </p>
    </Container>
  );
}

import type { Metadata } from "next";
import { Container } from "@/components/store/HomeSections";
import { SavedList } from "@/components/store/Saved";
import { getDictionary } from "@/lib/i18n";
import { customerApiFor } from "@/server/customer";
import { getStorefront } from "@/server/storefront";

export async function generateMetadata(): Promise<Metadata> {
  const { settings } = await getStorefront();
  return { title: getDictionary(settings.store.language).saved.title, robots: { index: false } };
}

/** Saved products: the list itself is in the browser (a guest's) or the account (synced to the browser). */
export default async function SavedPage() {
  const { settings } = await getStorefront();
  const t = getDictionary(settings.store.language);
  return (
    <Container className="pt-8 pb-16 sm:pt-12">
      <h1 className="display text-[clamp(2rem,5vw,3rem)]">{t.saved.title}</h1>
      <SavedList accounts={customerApiFor(settings) !== null} />
    </Container>
  );
}

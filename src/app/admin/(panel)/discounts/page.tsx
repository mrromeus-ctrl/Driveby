import type { Metadata } from "next";
import { DiscountManager } from "@/components/admin/DiscountManager";
import { Notice, PageHeader } from "@/components/admin/ui";
import { requireAdmin } from "@/server/admin";

export const metadata: Metadata = { title: "Discounts" };

export default async function DiscountsPage() {
  const admin = await requireAdmin();
  const settings = await admin.loadSettings();
  const codes = admin.listDiscounts ? await admin.listDiscounts() : null;

  return (
    <>
      <PageHeader
        title="Discounts"
        description="Codes shoppers enter at checkout for money off or free delivery. They can be combined with reward points."
      />
      {codes === null ? (
        <Notice tone="info">Discount codes need the store to be connected to Supabase.</Notice>
      ) : (
        <DiscountManager
          codes={codes}
          money={{ currency: settings.store.currency, locale: "en" }}
          preview={Boolean(admin.preview)}
        />
      )}
    </>
  );
}
